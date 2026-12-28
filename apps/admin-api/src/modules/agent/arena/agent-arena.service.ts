// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1574 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  ConflictException,
  Injectable,
  Logger,
  Optional,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import {
  In,
  type DataSource,
  type EntityManager,
  type Repository,
} from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { recordOwnershipAssertion } from "../../../common/guards/ownership-assertion.store";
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
  ARENA_ELO_BASE,
  ARENA_ELO_K,
  computeArenaLeaderboard,
  computeVoteEloDeltas,
  redactBlindErrorMessage,
  shuffleLanesWithCryptoRandom,
} from "./arena-elo.util";
import {
  ArenaCompareRequestDto,
  ArenaCompareResponseDto,
  ArenaCompareSummaryDto,
  ArenaEloDeltaDto,
  ArenaLeaderboardQueryDto,
  ArenaLeaderboardResponseDto,
  ArenaModelResultDto,
  ArenaRevealedLaneDto,
  ArenaRevealResponseDto,
  ArenaVoteRequestDto,
  ArenaVoteResponseDto,
} from "./dto/arena.dto";
import {
  ARENA_LANE_KEYS,
  AgentArenaRun,
  type AgentArenaLaneRecord,
  type ArenaLaneKey,
} from "./entities/agent-arena-run.entity";
import {
  ARENA_VOTE_OUTCOMES,
  AgentArenaVote,
  type ArenaVoteWinnerLane,
} from "./entities/agent-arena-vote.entity";

const PROMPT_MAX_CHARS = 16_000;
const PROMPT_PREVIEW_MAX_CHARS = 300;
const SYSTEM_PROMPT_MAX_CHARS = 8_000;
const MODEL_REF_MAX_CHARS = 160;
const MIN_MODEL_REFS = 2;
const MAX_MODEL_REFS = 4;
const MAX_TOKENS_LIMIT = 8_192;

const TASK_TAG_MAX_CHARS = 64;
const VOTE_NOTE_MAX_CHARS = 500;
const DEFAULT_LEADERBOARD_RANGE_DAYS = 30;
const MIN_LEADERBOARD_RANGE_DAYS = 1;
const MAX_LEADERBOARD_RANGE_DAYS = 365;
const RUN_LOOKUP_CHUNK_SIZE = 500;

const ARENA_RUN_OWNERSHIP_RESOURCE = "agent_arena_run";
const TASK_TAG_RE = /^[a-z0-9][a-z0-9_.:/-]{0,63}$/;
const VOTE_OUTCOME_SET = new Set<string>(ARENA_VOTE_OUTCOMES);
const LANE_KEY_SET = new Set<string>(ARENA_LANE_KEYS);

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

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const candidate = err as {
    code?: unknown;
    driverError?: { code?: unknown };
  };
  return candidate.code === "23505" || candidate.driverError?.code === "23505";
}

function hasTransactionalManager<T extends object>(
  repo: Repository<T>,
): repo is Repository<T> & { manager: EntityManager } {
  const manager = (repo as { manager?: { transaction?: unknown } }).manager;
  return Boolean(manager && typeof manager.transaction === "function");
}

function resolveCanonicalModelRef(result: ArenaModelResultDto): string {
  const provider = result.resolvedProvider?.trim().toLowerCase();
  const model = result.resolvedModel?.trim();
  if (provider && model) {
    return formatProviderModelRef(provider, model).slice(
      0,
      MODEL_REF_MAX_CHARS,
    );
  }
  if (model) {
    return model.slice(0, MODEL_REF_MAX_CHARS);
  }
  return result.modelRef.trim().slice(0, MODEL_REF_MAX_CHARS);
}

function dedupeNonEmptyStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * FEAT-MULTI-MODEL-ARENA / FEAT-ARENA-BLIND-ELO：多模型并行对比竞技场服务。
 *
 * 硬性隔离不变量：
 *  1. 强制 `tools: []`、`toolChoice: "none"` 且 `sessionId: null`，绝不执行任何外部工具，
 *     绝不写入 `agent_steps`，绝不修改原会话状态，也不污染原会话的用量台账；
 *  2. 传入可选 `sessionId` 时先经 `assertAgentSessionAccess(viewer, session, { mode: "read" })`
 *     校验属主（非属主同形 404），仅只读加载脱敏后的最近若干轮上下文作为背景；
 *  3. 通过 `Promise.allSettled` 与单路独立超时信号并行调用 2..4 路模型，单路超时或异常
 *     绝不中断兄弟模型返回；
 *  4. 历史上下文、提示词摘要、模型正文、错误文案与评审备注均通过 `RuntimeSecretScrubber`
 *     做兜底脱敏；
 *  5. 盲测模式下使用密码学随机数（`crypto.randomInt`）打乱通道顺序，在投票或主动揭晓前
 *     彻底隐去 Provider / 模型名 / 估算费用，投票采用属主校验 + `(arena_run_id, user_id)` 唯一约束。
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
    @Optional()
    @InjectRepository(AgentArenaRun)
    private readonly runRepo?: Repository<AgentArenaRun>,
    @Optional()
    @InjectRepository(AgentArenaVote)
    private readonly voteRepo?: Repository<AgentArenaVote>,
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
    const blindMode = this.validateBlindMode(dto?.blindMode);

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

    const rawResults: ArenaModelResultDto[] = settled.map((entry, idx) => {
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

    // 盲测模式使用密码学安全随机洗牌消除通道位置与品牌偏见；非盲测保持原始顺序兼容既有调用方。
    const orderedResults = blindMode
      ? shuffleLanesWithCryptoRandom(rawResults)
      : rawResults;

    const persistedLanes: AgentArenaLaneRecord[] = orderedResults.map(
      (item, idx) => {
        const laneKey: ArenaLaneKey = ARENA_LANE_KEYS[idx];
        return {
          laneKey,
          modelRef: resolveCanonicalModelRef(item),
          requestedModelRef: item.modelRef,
          providerId: item.resolvedProvider ?? null,
          model: item.resolvedModel ?? null,
          alias: STANDARD_ALIAS_SET.has(item.modelRef) ? item.modelRef : null,
          status: item.status,
          latencyMs: item.latencyMs,
          ttftMs: item.ttftMs ?? null,
          costMicroUsd: item.estimatedCostMicroUsd ?? null,
          inputTokens: item.promptTokens ?? null,
          outputTokens: item.completionTokens ?? null,
        };
      },
    );

    const arenaRunId = await this.persistArenaRun({
      viewer: viewer ?? null,
      sessionId,
      blindMode,
      prompt,
      lanes: persistedLanes,
      scrubber,
    });

    const displayedResults: ArenaModelResultDto[] = orderedResults.map(
      (item, idx) => {
        const laneKey: ArenaLaneKey = ARENA_LANE_KEYS[idx];
        if (!blindMode) {
          return {
            ...item,
            laneKey,
            blindMasked: false,
          };
        }
        const maskedErr =
          item.errorMessage !== undefined
            ? redactBlindErrorMessage(item.errorMessage, laneKey, [
                item.modelRef,
                item.resolvedProvider,
                item.resolvedModel,
                item.resolvedProvider && item.resolvedModel
                  ? formatProviderModelRef(
                      item.resolvedProvider,
                      item.resolvedModel,
                    )
                  : undefined,
              ])
            : undefined;
        return {
          laneKey,
          blindMasked: true,
          modelRef: `Model ${laneKey}`,
          status: item.status,
          content: item.content,
          ...(maskedErr !== undefined ? { errorMessage: maskedErr } : {}),
          latencyMs: item.latencyMs,
          ...(item.ttftMs !== undefined ? { ttftMs: item.ttftMs } : {}),
          ...(item.promptTokens !== undefined
            ? { promptTokens: item.promptTokens }
            : {}),
          ...(item.completionTokens !== undefined
            ? { completionTokens: item.completionTokens }
            : {}),
          ...(item.finishReason !== undefined
            ? { finishReason: item.finishReason }
            : {}),
        };
      },
    );

    const summary = this.buildSummary(displayedResults, totalWallMs, blindMode);

    return {
      results: displayedResults,
      summary,
      ...(sessionId
        ? {
            sessionId,
            contextMessageCount: sessionContext?.historyMessages.length ?? 0,
          }
        : {}),
      ...(arenaRunId ? { arenaRunId } : {}),
      blindMode,
      revealed: !blindMode,
    };
  }

  /**
   * 为指定竞技场对比记录提交成对投票（属主校验 + 防重复 409 + 自动揭晓 + 返回即时 Elo 增量）。
   */
  async voteRun(
    runId: string,
    dto: ArenaVoteRequestDto,
    viewer: AuthUser | null | undefined,
  ): Promise<ArenaVoteResponseDto> {
    if (!this.runRepo || !this.voteRepo) {
      throw new AppError("STATUS_SERVICE_UNAVAILABLE", {
        detail: "当前运行环境未装配竞技场投票持久化仓储",
      });
    }

    const userId = this.requireUserId(viewer);
    const cleanRunId = this.validateRequiredRunId(runId);
    const winnerLane = this.validateWinnerLane(dto?.winnerLane);
    const taskTag = this.validateTaskTag(dto?.taskTag);
    const scrubber = new RuntimeSecretScrubber();
    const note = this.validateAndScrubNote(dto?.note, scrubber);

    const run = await this.runRepo.findOne({ where: { id: cleanRunId } });
    if (!run || run.userId !== userId) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "竞技场对比记录不存在或无权操作",
      });
    }
    recordOwnershipAssertion(ARENA_RUN_OWNERSHIP_RESOURCE, "write");

    const lanes = Array.isArray(run.lanesJson) ? run.lanesJson : [];
    if (lanes.length < MIN_MODEL_REFS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "该次对比记录缺少有效通道数据，无法投票",
      });
    }

    let winnerModelRef: string | null = null;
    let loserModelRefs: string[] = [];

    if (LANE_KEY_SET.has(winnerLane)) {
      const winnerLaneRecord = lanes.find((l) => l.laneKey === winnerLane);
      if (!winnerLaneRecord) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `通道「${winnerLane}」不存在于本次对比中`,
        });
      }
      winnerModelRef = winnerLaneRecord.modelRef.slice(0, MODEL_REF_MAX_CHARS);
      loserModelRefs = dedupeNonEmptyStrings(
        lanes
          .filter((l) => l.laneKey !== winnerLane)
          .map((l) => l.modelRef)
          .filter((ref) => ref && ref !== winnerModelRef),
      );
    } else {
      winnerModelRef = null;
      loserModelRefs = dedupeNonEmptyStrings(lanes.map((l) => l.modelRef));
    }

    const now = new Date();
    const targetRevealedAt = run.revealedAt ?? now;

    const persistVoteAndReveal = async (
      runsRepo: Repository<AgentArenaRun>,
      votesRepo: Repository<AgentArenaVote>,
    ): Promise<AgentArenaVote> => {
      const existing = await votesRepo.findOne({
        where: { arenaRunId: run.id, userId },
      });
      if (existing) {
        throw new AppError("STATUS_CONFLICT", {
          detail: "本次对比已完成投票，不能重复投票",
        });
      }

      const created = votesRepo.create({
        arenaRunId: run.id,
        userId,
        winnerLane,
        winnerModelRef,
        loserModelRefsJson: loserModelRefs,
        taskTag,
        note,
      });
      const saved = await votesRepo.save(created);

      if (!run.revealedAt) {
        await runsRepo.update({ id: run.id }, { revealedAt: targetRevealedAt });
      }
      return saved;
    };

    let savedVote: AgentArenaVote;
    try {
      if (hasTransactionalManager(this.runRepo)) {
        savedVote = await this.runRepo.manager.transaction((em) =>
          persistVoteAndReveal(
            em.getRepository(AgentArenaRun),
            em.getRepository(AgentArenaVote),
          ),
        );
      } else {
        savedVote = await persistVoteAndReveal(this.runRepo, this.voteRepo);
      }
    } catch (err: unknown) {
      if (err instanceof ConflictException) {
        throw err;
      }
      if (isPgUniqueViolation(err)) {
        throw new AppError("STATUS_CONFLICT", {
          detail: "本次对比已完成投票，不能重复投票",
        });
      }
      throw err;
    }

    const since = new Date(
      Date.now() - DEFAULT_LEADERBOARD_RANGE_DAYS * 24 * 60 * 60 * 1000,
    );
    const windowVotes = await this.loadVotesSince(since, null);
    const allVotesIncludingTarget = windowVotes.some(
      (v) => v.id === savedVote.id,
    )
      ? windowVotes
      : [...windowVotes, savedVote];

    const deltaMap = computeVoteEloDeltas({
      allVotesIncludingTarget,
      targetVote: savedVote,
      baseRating: ARENA_ELO_BASE,
      kFactor: ARENA_ELO_K,
    });

    const revealedLanes: ArenaRevealedLaneDto[] = lanes.map((lane) => {
      const delta = deltaMap.get(lane.modelRef);
      return {
        laneKey: lane.laneKey,
        modelRef: lane.modelRef,
        ...(lane.requestedModelRef !== undefined
          ? { requestedModelRef: lane.requestedModelRef }
          : {}),
        providerId: lane.providerId ?? null,
        model: lane.model ?? null,
        ...(lane.alias !== undefined ? { alias: lane.alias } : {}),
        status: lane.status,
        latencyMs: lane.latencyMs,
        ...(lane.ttftMs !== undefined ? { ttftMs: lane.ttftMs } : {}),
        costMicroUsd: lane.costMicroUsd ?? null,
        inputTokens: lane.inputTokens ?? null,
        outputTokens: lane.outputTokens ?? null,
        ...(delta
          ? {
              eloBefore: delta.eloBefore,
              eloAfter: delta.eloAfter,
              eloDelta: delta.delta,
            }
          : {}),
      };
    });

    const seenDeltaRefs = new Set<string>();
    const eloDeltas: ArenaEloDeltaDto[] = [];
    for (const lane of lanes) {
      if (seenDeltaRefs.has(lane.modelRef)) continue;
      seenDeltaRefs.add(lane.modelRef);
      const delta = deltaMap.get(lane.modelRef);
      if (delta) {
        eloDeltas.push({
          modelRef: delta.modelRef,
          eloBefore: delta.eloBefore,
          eloAfter: delta.eloAfter,
          delta: delta.delta,
        });
      }
    }

    return {
      voteId: savedVote.id,
      arenaRunId: run.id,
      winnerLane: savedVote.winnerLane,
      winnerModelRef: savedVote.winnerModelRef ?? null,
      loserModelRefs: savedVote.loserModelRefsJson ?? [],
      taskTag: savedVote.taskTag ?? null,
      note: savedVote.note ?? null,
      revealedAt: targetRevealedAt.toISOString(),
      createdAt: (savedVote.createdAt instanceof Date
        ? savedVote.createdAt
        : now
      ).toISOString(),
      revealedLanes,
      eloDeltas,
    };
  }

  /**
   * 在不投票的情况下主动揭晓盲测对比的真实模型身份（属主校验 + 幂等写入 `revealedAt`）。
   */
  async revealRun(
    runId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<ArenaRevealResponseDto> {
    if (!this.runRepo) {
      throw new AppError("STATUS_SERVICE_UNAVAILABLE", {
        detail: "当前运行环境未装配竞技场运行持久化仓储",
      });
    }

    const userId = this.requireUserId(viewer);
    const cleanRunId = this.validateRequiredRunId(runId);

    const run = await this.runRepo.findOne({ where: { id: cleanRunId } });
    if (!run || run.userId !== userId) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "竞技场对比记录不存在或无权操作",
      });
    }
    recordOwnershipAssertion(ARENA_RUN_OWNERSHIP_RESOURCE, "write");

    let revealedAt = run.revealedAt;
    if (!revealedAt) {
      revealedAt = new Date();
      await this.runRepo.update({ id: run.id }, { revealedAt });
    }

    const existingVote = this.voteRepo
      ? await this.voteRepo.findOne({
          where: { arenaRunId: run.id, userId },
        })
      : null;

    const lanes = (Array.isArray(run.lanesJson) ? run.lanesJson : []).map(
      (lane): ArenaRevealedLaneDto => ({
        laneKey: lane.laneKey,
        modelRef: lane.modelRef,
        ...(lane.requestedModelRef !== undefined
          ? { requestedModelRef: lane.requestedModelRef }
          : {}),
        providerId: lane.providerId ?? null,
        model: lane.model ?? null,
        ...(lane.alias !== undefined ? { alias: lane.alias } : {}),
        status: lane.status,
        latencyMs: lane.latencyMs,
        ...(lane.ttftMs !== undefined ? { ttftMs: lane.ttftMs } : {}),
        costMicroUsd: lane.costMicroUsd ?? null,
        inputTokens: lane.inputTokens ?? null,
        outputTokens: lane.outputTokens ?? null,
      }),
    );

    return {
      arenaRunId: run.id,
      blindMode: Boolean(run.blindMode),
      revealedAt: revealedAt.toISOString(),
      voted: Boolean(existingVote),
      ...(existingVote ? { winnerLane: existingVote.winnerLane } : {}),
      lanes,
    };
  }

  /**
   * 计算确定性企业多模型 Elo 排行榜与紧凑两两交锋胜负矩阵（`base = 1000, K = 32`）。
   */
  async getLeaderboard(
    query: ArenaLeaderboardQueryDto = {},
  ): Promise<ArenaLeaderboardResponseDto> {
    if (!this.voteRepo || !this.runRepo) {
      throw new AppError("STATUS_SERVICE_UNAVAILABLE", {
        detail: "当前运行环境未装配竞技场投票持久化仓储",
      });
    }

    const rangeDays = this.validateRangeDays(query?.rangeDays);
    const tag = this.validateTaskTag(query?.tag);
    const since = new Date(Date.now() - rangeDays * 24 * 60 * 60 * 1000);

    const votes = await this.loadVotesSince(since, tag);
    const runIds = dedupeNonEmptyStrings(votes.map((v) => v.arenaRunId));
    const runsById = await this.loadRunsByIds(runIds);

    const computed = computeArenaLeaderboard({
      votes,
      runsById,
      baseRating: ARENA_ELO_BASE,
      kFactor: ARENA_ELO_K,
    });

    return {
      rangeDays,
      tag,
      baseElo: computed.baseElo,
      kFactor: computed.kFactor,
      totalVotes: computed.totalVotes,
      totalMatches: computed.totalMatches,
      generatedAt: new Date().toISOString(),
      models: computed.models,
      headToHead: computed.headToHead,
      availableTags: computed.availableTags,
    };
  }

  // ── 1. 输入校验与模型引用去重 ────────────────────────────────────────────

  private validatePrompt(raw: unknown): string {
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "prompt 必填且必须为字符串",
      });
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "prompt 不能为空白字符串",
      });
    }
    if (raw.length > PROMPT_MAX_CHARS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `prompt 长度不能超过 ${PROMPT_MAX_CHARS} 字符`,
      });
    }
    return trimmed;
  }

  private validateSystemPrompt(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "systemPrompt 必须为字符串",
      });
    }
    if (raw.length > SYSTEM_PROMPT_MAX_CHARS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `systemPrompt 长度不能超过 ${SYSTEM_PROMPT_MAX_CHARS} 字符`,
      });
    }
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private validateAndDedupeModelRefs(raw: unknown): string[] {
    if (!Array.isArray(raw)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "modelRefs 必填且必须为字符串数组",
      });
    }
    if (raw.length < MIN_MODEL_REFS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `modelRefs 至少需要 ${MIN_MODEL_REFS} 个模型或别名引用`,
      });
    }

    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      if (typeof item !== "string") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "modelRefs 每一项均必须为非空字符串",
        });
      }
      const trimmed = item.trim();
      if (!trimmed) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "modelRefs 中不能包含空白模型引用",
        });
      }
      if (trimmed.length > MODEL_REF_MAX_CHARS) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `modelRefs 单项长度不能超过 ${MODEL_REF_MAX_CHARS} 字符`,
        });
      }
      const normalized = STANDARD_ALIAS_SET.has(trimmed.toLowerCase())
        ? trimmed.toLowerCase()
        : trimmed;
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      deduped.push(normalized);
    }

    if (deduped.length < MIN_MODEL_REFS || deduped.length > MAX_MODEL_REFS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `modelRefs 去重后须保留 ${MIN_MODEL_REFS} 至 ${MAX_MODEL_REFS} 个不同的模型或别名引用（当前去重后为 ${deduped.length} 个）`,
      });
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
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "temperature 必须位于 [0, 2] 区间内",
      });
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
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `maxTokens 必须为 1..${MAX_TOKENS_LIMIT} 的正整数`,
      });
    }
    return raw;
  }

  private validateSessionId(raw: unknown): string | null {
    if (raw === undefined || raw === null || raw === "") return null;
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "sessionId 必须为合法 UUID 字符串",
      });
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (!UUID_SHAPE_RE.test(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "sessionId 格式非法，必须为合法 UUID",
      });
    }
    return trimmed;
  }

  private validateBlindMode(raw: unknown): boolean {
    if (raw === undefined || raw === null) return false;
    if (typeof raw !== "boolean") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "blindMode 必须为布尔值",
      });
    }
    return raw;
  }

  private validateRequiredRunId(raw: unknown): string {
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "runId 必须为合法 UUID 字符串",
      });
    }
    const trimmed = raw.trim();
    if (!UUID_SHAPE_RE.test(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "runId 格式非法，必须为合法 UUID",
      });
    }
    return trimmed;
  }

  private validateWinnerLane(raw: unknown): ArenaVoteWinnerLane {
    if (typeof raw !== "string" || !VOTE_OUTCOME_SET.has(raw)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "winnerLane 必须为 A、B、C、D、tie 或 both_bad",
      });
    }
    return raw as ArenaVoteWinnerLane;
  }

  private validateTaskTag(raw: unknown): string | null {
    if (raw === undefined || raw === null || raw === "") return null;
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "taskTag 必须为字符串",
      });
    }
    const normalized = raw.trim().toLowerCase();
    if (!normalized) return null;
    if (normalized.length > TASK_TAG_MAX_CHARS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `taskTag 长度不能超过 ${TASK_TAG_MAX_CHARS} 字符`,
      });
    }
    if (!TASK_TAG_RE.test(normalized)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "taskTag 仅支持小写字母、数字及 _ . : / -，且须以字母或数字开头",
      });
    }
    return normalized;
  }

  private validateAndScrubNote(
    raw: unknown,
    scrubber: RuntimeSecretScrubber,
  ): string | null {
    if (raw === undefined || raw === null || raw === "") return null;
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", { detail: "note 必须为字符串" });
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > VOTE_NOTE_MAX_CHARS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `note 长度不能超过 ${VOTE_NOTE_MAX_CHARS} 字符`,
      });
    }
    const scrubbed = scrubber
      .scrub(trimmed, {
        preserveDigests: true,
        maxLength: VOTE_NOTE_MAX_CHARS,
      })
      .trim()
      .slice(0, VOTE_NOTE_MAX_CHARS);
    return scrubbed || null;
  }

  private validateRangeDays(raw: unknown): number {
    if (raw === undefined || raw === null || raw === "") {
      return DEFAULT_LEADERBOARD_RANGE_DAYS;
    }
    const parsed = typeof raw === "string" ? Number(raw.trim()) : Number(raw);
    if (
      !Number.isSafeInteger(parsed) ||
      parsed < MIN_LEADERBOARD_RANGE_DAYS ||
      parsed > MAX_LEADERBOARD_RANGE_DAYS
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `rangeDays 必须为 ${MIN_LEADERBOARD_RANGE_DAYS}..${MAX_LEADERBOARD_RANGE_DAYS} 的整数`,
      });
    }
    return parsed;
  }

  private extractValidUserId(
    viewer: AuthUser | null | undefined,
  ): number | null {
    const id = viewer?.id;
    return typeof id === "number" && Number.isSafeInteger(id) && id > 0
      ? id
      : null;
  }

  private requireUserId(viewer: AuthUser | null | undefined): number {
    const id = this.extractValidUserId(viewer);
    if (id === null) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "无法识别当前登录用户身份",
      });
    }
    return id;
  }

  private buildPromptPreview(
    prompt: string,
    scrubber: RuntimeSecretScrubber,
  ): string {
    const collapsed = prompt.replace(/\s+/g, " ").trim();
    return scrubber
      .scrub(collapsed, {
        preserveDigests: true,
        maxLength: PROMPT_PREVIEW_MAX_CHARS,
      })
      .slice(0, PROMPT_PREVIEW_MAX_CHARS);
  }

  private async persistArenaRun(input: {
    viewer: AuthUser | null;
    sessionId: string | null;
    blindMode: boolean;
    prompt: string;
    lanes: AgentArenaLaneRecord[];
    scrubber: RuntimeSecretScrubber;
  }): Promise<string | undefined> {
    if (!this.runRepo) return undefined;
    const userId = this.extractValidUserId(input.viewer);
    if (userId === null) {
      if (input.blindMode) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "无法识别当前登录用户身份，无法持久化盲测对比记录",
        });
      }
      return undefined;
    }

    const entity = this.runRepo.create({
      userId,
      sessionId: input.sessionId,
      blindMode: input.blindMode,
      promptPreview: this.buildPromptPreview(input.prompt, input.scrubber),
      lanesJson: input.lanes,
      revealedAt: input.blindMode ? null : new Date(),
    });
    const saved = await this.runRepo.save(entity);
    return saved.id;
  }

  private async loadVotesSince(
    since: Date,
    tag: string | null,
  ): Promise<AgentArenaVote[]> {
    if (!this.voteRepo) return [];
    if (typeof this.voteRepo.createQueryBuilder === "function") {
      const qb = this.voteRepo
        .createQueryBuilder("v")
        .where("v.createdAt >= :since", { since });
      if (tag !== null) {
        qb.andWhere("v.taskTag = :tag", { tag });
      }
      return qb
        .orderBy("v.createdAt", "ASC")
        .addOrderBy("v.id", "ASC")
        .getMany();
    }

    // 兼容轻量单测 mock repository（未提供 QueryBuilder 时按内存过滤与排序）。
    const all = await this.voteRepo.find();
    const sinceMs = since.getTime();
    return all
      .filter((v) => {
        const createdMs =
          v.createdAt instanceof Date
            ? v.createdAt.getTime()
            : Date.parse(String(v.createdAt));
        if (!Number.isFinite(createdMs) || createdMs < sinceMs) return false;
        if (tag !== null && (v.taskTag ?? null) !== tag) return false;
        return true;
      })
      .sort((a, b) => {
        const diff =
          (a.createdAt instanceof Date
            ? a.createdAt.getTime()
            : Date.parse(String(a.createdAt))) -
          (b.createdAt instanceof Date
            ? b.createdAt.getTime()
            : Date.parse(String(b.createdAt)));
        if (diff !== 0) return diff;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
  }

  private async loadRunsByIds(
    runIds: readonly string[],
  ): Promise<Map<string, AgentArenaRun>> {
    const map = new Map<string, AgentArenaRun>();
    if (!this.runRepo || runIds.length === 0) return map;

    for (
      let offset = 0;
      offset < runIds.length;
      offset += RUN_LOOKUP_CHUNK_SIZE
    ) {
      const chunk = runIds.slice(offset, offset + RUN_LOOKUP_CHUNK_SIZE);
      const rows = await this.runRepo.find({
        where: { id: In(chunk) },
      });
      for (const row of rows) {
        map.set(row.id, row);
      }
    }
    return map;
  }

  // ── 2. 可选会话只读上下文加载与脱敏 ──────────────────────────────────────

  private async loadReadOnlySessionContext(
    sessionId: string,
    viewer: AuthUser | null,
    scrubber: RuntimeSecretScrubber,
  ): Promise<SessionContextLoadResult> {
    if (!this.sessions) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "当前运行环境未装配会话服务，无法带入 sessionId 历史上下文",
      });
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
    blindMode = false,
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
        if (!blindMode && typeof item.estimatedCostMicroUsd === "number") {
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
      ...(fastest?.laneKey ? { fastestLaneKey: fastest.laneKey } : {}),
      ...(!blindMode && cheapest
        ? { cheapestModelRef: cheapest.modelRef }
        : {}),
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
