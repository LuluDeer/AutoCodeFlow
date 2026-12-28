import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { ProjectAccessService } from "../project/project-access.service";
import {
  buildPreview,
  computePolicyGeneration,
  currentPolicySnapshot,
} from "../workbench/preview-validator";
import {
  ChannelInboundRateLimiter,
  evaluateChannelInboundPipeline,
  mergeChannelInboundPipelinePolicy,
  parseChannelInboundPipelinePolicyFromConfig,
  type ChannelInboundDropReason,
  type ChannelInboundPipelineAction,
  type ChannelInboundPipelinePolicy,
  type ChannelInboundPipelineResult,
} from "./channel-inbound-pipeline.util";
import { ChannelInboundRouterService } from "./channel-inbound-router.service";
import type { ChannelRouteMatchType } from "./dto/channel-route.dto";
import type { ImIntakeDto, ImIntakeResultDto } from "./dto/im-intake.dto";
import {
  CHANNEL_ROUTE_PLATFORMS,
  type ChannelRouteMode,
  type ChannelRoutePlatform,
} from "./entities/channel-route-rule.entity";
import { ImIdentityService } from "./im-identity.service";
import { ImPairingService } from "./im-pairing.service";
import {
  buildChallengeResponse,
  extractImMessage,
  isChallengeRequest,
  type ImWebhookMessage,
  type ImWebhookQuery,
} from "./im-webhook.adapter";
import { scanImMessage, type ImInjectionScanResult } from "./injection-guard";

const MAX_EXTERNAL_ID_LEN = 160;

/**
 * 可选通道上下文扩展：兼容既有 `ImIntakeDto`，同时支持上层/webhook 透传群聊、线程、
 * 消息 ID、机器人回环/提及信号以支撑唤醒闸门、信任分级锁定、限流与线程会话绑定；
 * 未绑定时可透传 `senderDisplay` 用于签发自服务配对码。
 */
export type ImIntakeChannelInput = ImIntakeDto & {
  externalChatId?: string;
  externalThreadId?: string;
  chatId?: string;
  threadId?: string;
  messageId?: string;
  senderDisplay?: string;
  isBotSelf?: boolean;
  isGroupChat?: boolean;
  mentionedBot?: boolean;
  mentionedAll?: boolean;
  /** 可选单次调用管道策略覆写（未传时读 ConfigService 默认策略）。 */
  pipelinePolicy?: ChannelInboundPipelinePolicy;
};

/** 命中 `employee_chat` 路由规则后附带的双向员工对话派发结果。 */
export interface ImIntakeRouteDispatchResult {
  mode: "employee_chat";
  action: "dispatched" | "dispatch_port_unwired";
  routeRuleId: string | null;
  employeeId: string | null;
  sessionId: string | null;
  reusedSession: boolean;
  dispatchStatus: string | null;
  externalChatId: string;
  externalThreadId: string;
}

/** 保持与 `ImIntakeResultDto` 完全兼容，附带管道评估、静默丢弃标记及可选 `routeDispatch`。 */
export type ImIntakeServiceResult = ImIntakeResultDto & {
  routeDispatch?: ImIntakeRouteDispatchResult;
  /** 命中自回环 / `@all` / 群聊唤醒闸门时静默丢弃并回 200（防止平台重试风暴）。 */
  dropped?: boolean;
  dropReason?: ChannelInboundDropReason;
  /** 通道信任分级锁定触发降级为只读 `preview_only` 时的原因。 */
  lockdownDowngraded?: boolean;
  lockdownReason?: string;
  /** 本次入站消息的 6 段管道判定与围栏元数据。 */
  pipeline?: ChannelInboundPipelineResult;
};

/** 管理面纯只读预演入参（支持直接传平台原始 payload 或结构化消息字段）。 */
export interface ImPipelineDryRunInput {
  platform: string;
  rawPayload?: Record<string, unknown>;
  query?: ImWebhookQuery;
  senderId?: string;
  message?: string;
  chatId?: string;
  threadId?: string;
  messageId?: string;
  isBotSelf?: boolean;
  isGroupChat?: boolean;
  mentionedBot?: boolean;
  mentionedAll?: boolean;
  identityVerified?: boolean;
  lookupIdentity?: boolean;
  requestedMode?: ChannelRouteMode;
  policy?: ChannelInboundPipelinePolicy;
}

/** 管理面只读路由预演摘要。 */
export interface ImPipelineDryRunRoutePreview {
  matched: boolean;
  matchType: ChannelRouteMatchType;
  ruleId: string | null;
  employeeId: string | null;
  ruleMode: ChannelRouteMode | null;
  effectiveRouteMode: ChannelRouteMode | "blocked";
}

/** 管理面只读管道预演完整报告（零副作用）。 */
export interface ImPipelineDryRunResult {
  sideEffects: "none";
  mode: "challenge" | "extract_failed" | "message";
  platform: string;
  allowed: boolean;
  action:
    | ChannelInboundPipelineAction
    | "challenge_echo"
    | "challenge_invalid"
    | "extract_failed"
    | "blocked_injection";
  reason?: string;
  challengeEcho?: string | null;
  extracted: ImWebhookMessage | null;
  pipeline: ChannelInboundPipelineResult | null;
  scan: ImInjectionScanResult | null;
  routeMatch: ImPipelineDryRunRoutePreview | null;
  identityLookup?: {
    checked: boolean;
    verified: boolean;
    platformUserId: number | null;
  };
}

function normalizeOptionalExternalId(raw: string | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_EXTERNAL_ID_LEN);
}

function isChannelRoutePlatform(
  platform: string,
): platform is ChannelRoutePlatform {
  return (CHANNEL_ROUTE_PLATFORMS as readonly string[]).includes(platform);
}

/**
 * N6 + W47-4 · IM 一等入口 Intake 编排核心。
 *
 * 一条已验签的 IM 消息 → 6 段纯管道门控（自回环/@all/群聊唤醒/通道信任锁定/滑动窗口限流/围栏隔离）→
 * 注入扫描 → 身份解析与绑定校验 → ProjectRole 校验 → 方案卡预览；若注入了
 * `ChannelInboundRouterService` 且命中 `employee_chat` 路由规则（且未被信任锁定降级），
 * 则附带 `<untrusted-source source="im">` 围栏载荷派发双向员工对话并返回 `routeDispatch`。
 *
 * 跨模块只 import workbench 的纯函数文件，不 import WorkbenchModule；
 * `ChannelInboundRouterService` 同属 `ImIdentityModule`，无模块环。
 */
@Injectable()
export class ImIntakeService {
  private readonly logger = new Logger(ImIntakeService.name);
  private readonly rateLimiter = new ChannelInboundRateLimiter();

  constructor(
    private readonly imIdentity: ImIdentityService,
    private readonly projectAccess: ProjectAccessService,
    @Optional()
    private readonly channelRouter?: ChannelInboundRouterService,
    @Optional()
    private readonly pairingSvc?: ImPairingService,
    @Optional()
    private readonly config?: ConfigService,
  ) {}

  /** 读取当前实例生效的环境变量级默认入站管道策略（零 DB 依赖）。 */
  getPipelinePolicy(): ChannelInboundPipelinePolicy {
    if (!this.config) return {};
    return parseChannelInboundPipelinePolicyFromConfig((key) =>
      this.config?.get<string>(key),
    );
  }

  /** 清空内存滑动窗口限流桶（仅供受控单测复位）。 */
  resetRateLimiter(): void {
    this.rateLimiter.clear();
  }

  /**
   * 管理员只读预演：完整跑通 challenge / 平台提取 / 6 段管道 / 注入扫描 / 路由规则预演。
   * 严格零副作用：不写入限流桶（`consumeRateLimit: false`）、不签发配对码、不派发员工会话、不写库。
   */
  async dryRunPipeline(
    input: ImPipelineDryRunInput,
  ): Promise<ImPipelineDryRunResult> {
    const platform = (input.platform || "").trim();
    if (!isChannelRoutePlatform(platform)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `不支持的 IM 平台：${platform || "(empty)"}`,
      });
    }

    // 1. Challenge 预演分支（企微 query echostr / 飞书 query challenge / Slack body url_verification）
    if (isChallengeRequest(input.query, input.rawPayload)) {
      const echo = buildChallengeResponse(input.query, input.rawPayload);
      return {
        sideEffects: "none",
        mode: "challenge",
        platform,
        allowed: echo !== null,
        action: echo !== null ? "challenge_echo" : "challenge_invalid",
        ...(echo === null ? { reason: "IM challenge 回显串缺失或非法" } : {}),
        challengeEcho: echo,
        extracted: null,
        pipeline: null,
        scan: null,
        routeMatch: null,
      };
    }

    // 2. 平台原始 payload 提取（若提供 rawPayload）
    let extracted: ImWebhookMessage | null = null;
    if (input.rawPayload !== undefined) {
      extracted = extractImMessage(platform, input.rawPayload);
      if (!extracted) {
        return {
          sideEffects: "none",
          mode: "extract_failed",
          platform,
          allowed: false,
          action: "extract_failed",
          reason: "IM 消息 payload 无法提取 senderId 或正文",
          extracted: null,
          pipeline: null,
          scan: null,
          routeMatch: null,
        };
      }
    }

    const senderId = (input.senderId ?? extracted?.senderId ?? "").trim();
    const rawMessage = input.message ?? extracted?.text ?? "";
    if (!senderId || !rawMessage.trim()) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "dry-run 需提供 rawPayload，或同时提供非空 senderId 与 message",
      });
    }

    const chatId =
      normalizeOptionalExternalId(input.chatId ?? extracted?.chatId) ??
      undefined;
    const threadId =
      normalizeOptionalExternalId(input.threadId ?? extracted?.threadId) ??
      undefined;
    const messageId =
      normalizeOptionalExternalId(input.messageId ?? extracted?.messageId) ??
      undefined;
    const isBotSelf = input.isBotSelf ?? extracted?.isBotSelf;
    const isGroupChat = input.isGroupChat ?? extracted?.isGroupChat;
    const mentionedBot = input.mentionedBot ?? extracted?.mentionedBot;
    const mentionedAll = input.mentionedAll ?? extracted?.mentionedAll;

    // 3. 可选只读身份查询（绝不签发配对码）
    let identityVerified = input.identityVerified ?? true;
    let identityLookup: ImPipelineDryRunResult["identityLookup"];
    if (input.lookupIdentity === true) {
      const bound = await this.imIdentity.resolveIdentity(platform, senderId);
      const verified = Boolean(
        bound && bound.verified === true && bound.platformUserId != null,
      );
      identityLookup = {
        checked: true,
        verified,
        platformUserId: bound?.platformUserId ?? null,
      };
      if (input.identityVerified === undefined) {
        identityVerified = verified;
      }
    }

    // 4. 可选只读路由命中预演（纯 SELECT，不派发、不建会话）
    let routeRuleMode: ChannelRouteMode | null = null;
    let matchedRuleId: string | null = null;
    let matchedEmployeeId: string | null = null;
    let routeMatched = false;
    let routeMatchType: ChannelRouteMatchType = "none";
    if (this.channelRouter) {
      const resolved = await this.channelRouter.resolveRoute(
        platform,
        (chatId ?? senderId).slice(0, MAX_EXTERNAL_ID_LEN),
      );
      routeMatched = resolved.matched;
      routeMatchType = resolved.matchType;
      matchedRuleId = resolved.rule?.id ?? null;
      matchedEmployeeId = resolved.rule?.employeeId ?? null;
      routeRuleMode = resolved.rule?.mode ?? null;
    }

    const requestedMode: ChannelRouteMode =
      input.requestedMode ?? routeRuleMode ?? "employee_chat";
    const effectivePolicy = mergeChannelInboundPipelinePolicy(
      this.getPipelinePolicy(),
      input.policy,
    );

    // 5. 零副作用评估 6 段纯管道（consumeRateLimit: false，不修改限流桶）
    const pipeline = evaluateChannelInboundPipeline(
      {
        platform,
        senderId,
        text: rawMessage,
        chatId,
        threadId,
        messageId,
        isBotSelf,
        isGroupChat,
        mentionedBot,
        mentionedAll,
        identityVerified,
        requestedMode,
      },
      effectivePolicy,
      this.rateLimiter,
      { consumeRateLimit: false },
    );

    // 6. 确定性 prompt-injection 扫描（在原始未脱隐形字符的正文上执行，确保隐形走私也被检出）
    const scan = scanImMessage(rawMessage);

    const routeMatch: ImPipelineDryRunRoutePreview | null = this.channelRouter
      ? {
          matched: routeMatched,
          matchType: routeMatchType,
          ruleId: matchedRuleId,
          employeeId: matchedEmployeeId,
          ruleMode: routeRuleMode,
          effectiveRouteMode: pipeline.trustLockdown.effectiveRouteMode,
        }
      : null;

    const allowed = pipeline.allowed && scan.safe;
    const action: ImPipelineDryRunResult["action"] = !pipeline.allowed
      ? pipeline.action
      : !scan.safe
        ? "blocked_injection"
        : "allow";
    const reason = !pipeline.allowed
      ? pipeline.reason
      : !scan.safe
        ? "IM 消息命中 CRITICAL 注入防护规则"
        : undefined;

    return {
      sideEffects: "none",
      mode: "message",
      platform,
      allowed,
      action,
      ...(reason ? { reason } : {}),
      extracted,
      pipeline,
      scan,
      routeMatch,
      ...(identityLookup ? { identityLookup } : {}),
    };
  }

  async intake(dto: ImIntakeChannelInput): Promise<ImIntakeServiceResult> {
    const explicitChatId = normalizeOptionalExternalId(
      dto.externalChatId ?? dto.chatId,
    );
    const explicitThreadId = normalizeOptionalExternalId(
      dto.externalThreadId ?? dto.threadId,
    );
    const externalMessageId = normalizeOptionalExternalId(dto.messageId);
    const effectivePolicy = mergeChannelInboundPipelinePolicy(
      this.getPipelinePolicy(),
      dto.pipelinePolicy,
    );

    // ── 0. 入站中间件管道：自回环 / @all / 群聊唤醒 / 通道锁定 / 滑动窗口限流 / 围栏 ──
    const pipeline = evaluateChannelInboundPipeline(
      {
        platform: dto.platform,
        senderId: dto.imSenderId,
        text: dto.message,
        chatId: explicitChatId ?? undefined,
        threadId: explicitThreadId ?? undefined,
        messageId: externalMessageId ?? undefined,
        isBotSelf: dto.isBotSelf,
        isGroupChat: dto.isGroupChat,
        mentionedBot: dto.mentionedBot,
        mentionedAll: dto.mentionedAll,
        identityVerified: true,
      },
      effectivePolicy,
      this.rateLimiter,
      { consumeRateLimit: true },
    );

    if (
      pipeline.action === "dropped_bot_echo" ||
      pipeline.action === "dropped_at_all" ||
      pipeline.action === "dropped_wake_gate"
    ) {
      return {
        checks: [],
        card: null as unknown as ImIntakeResultDto["card"],
        eligible: false,
        cardHash: "",
        policyGeneration: computePolicyGeneration(currentPolicySnapshot()),
        identity: null as unknown as ImIntakeResultDto["identity"],
        scan: { safe: true, findings: [] },
        dropped: true,
        dropReason: pipeline.action,
        pipeline,
      };
    }

    if (pipeline.action === "rate_limited") {
      throw new AppError(ErrorCode.RATE_LIMITED, {
        detail: `IM 入站触发滑动窗口限流（维度=${pipeline.rateLimit?.limitedBy ?? "sender"}）`,
        limitedBy: pipeline.rateLimit?.limitedBy,
        retryAfterMs: pipeline.rateLimit?.retryAfterMs,
      });
    }

    if (pipeline.action === "blocked_channel_lockdown") {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `IM 入站通道已被信任策略锁定：${pipeline.reason ?? "channel_trust_lockdown"}`,
        reason: pipeline.reason ?? "channel_trust_lockdown",
        trustTier: pipeline.trustTier,
      });
    }

    // ── 1. 注入扫描：在原文上执行，CRITICAL 命中即拒绝，且不进入身份解析 ──────
    const scan: ImInjectionScanResult = scanImMessage(dto.message);
    if (!scan.safe) {
      const rules = scan.findings
        .filter((f) => f.severity === "CRITICAL")
        .map((f) => `${f.rule}（${f.evidence}）`)
        .join("、");
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `IM 消息命中注入防护规则，已拒绝入站：${rules || "存在 CRITICAL 命中"}`,
      });
    }

    // ── 2. 身份解析与绑定校验：无绑定 / 未验签 / 未分配 user 一律拒绝 ──
    const identity = await this.imIdentity.resolveIdentity(
      dto.platform,
      dto.imSenderId,
    );
    if (
      !identity ||
      identity.verified !== true ||
      identity.platformUserId == null
    ) {
      // 零 LLM 成本自助配对引导：当挂载了 ImPairingService 且平台受支持时，
      // 幂等签发/复用 10 分钟一次性配对码并附在拒绝详情中，不阻断 fail-closed 拦截。
      if (this.pairingSvc && isChannelRoutePlatform(dto.platform)) {
        try {
          const issued = await this.pairingSvc.issueOrReusePairingCode(
            dto.platform,
            dto.imSenderId,
            dto.senderDisplay ?? null,
            explicitChatId,
          );
          throw new AppError(ErrorCode.VALIDATION_FAILED, {
            detail: `IM 发送方未绑定平台用户或验签未通过，禁止生成方案卡。${issued.replyText}`,
            pairingCode: issued.pairing.code,
            pairingExpiresAt: issued.pairing.expiresAt.toISOString(),
            pairingReused: issued.reused,
            pairingReplyText: issued.replyText,
          });
        } catch (err: unknown) {
          if (err instanceof AppError) throw err;
          this.logger.warn(
            `[ImIntakeService] pairing code issuance failed (falling back to standard unbound rejection): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail:
          "IM 发送方未绑定平台用户或验签未通过，禁止生成方案卡（请先完成 verify-bind）",
      });
    }

    // ── 3. ProjectRole 校验：项目级绑定需 ≥viewer；平台级绑定（projectId=null）跳过 ──
    if (identity.projectId != null) {
      const allowed = await this.projectAccess.hasProjectRole(
        identity.platformUserId,
        identity.projectId,
        "viewer",
      );
      if (!allowed) {
        throw new AppError(ErrorCode.PROJECT_ACCESS_DENIED, {
          detail: `IM 绑定用户 ${identity.platformUserId} 在项目 ${identity.projectId} 上不具备 viewer 角色，禁止生成方案卡`,
        });
      }
    }

    // ── 4. 生成方案卡预览：cleanedMessage 作为 goal 直接复用 workbench 纯函数 ──
    const preview = buildPreview({
      goal: pipeline.cleanedMessage,
      cadence: dto.cadence,
    });
    const baseResult: ImIntakeServiceResult = {
      checks: preview.checks,
      card: preview.card,
      eligible: preview.eligible,
      cardHash: preview.cardHash,
      policyGeneration: computePolicyGeneration(currentPolicySnapshot()),
      identity: {
        platformUserId: identity.platformUserId,
        projectId: identity.projectId,
        projectRole: identity.projectRole,
      },
      scan: { safe: scan.safe, findings: scan.findings },
      pipeline,
    };

    // ── 5. 可选双向员工路由：仅在命中 employee_chat 规则且未被信任锁定降级时派发 ──
    if (this.channelRouter && isChannelRoutePlatform(dto.platform)) {
      const externalChatId = (explicitChatId ?? dto.imSenderId).slice(
        0,
        MAX_EXTERNAL_ID_LEN,
      );
      const externalThreadId = (
        explicitThreadId ??
        (explicitChatId
          ? `chat:${externalChatId}:${dto.imSenderId}`
          : `dm:${dto.imSenderId}`)
      ).slice(0, MAX_EXTERNAL_ID_LEN);

      const routed = await this.channelRouter.routeInboundMessage({
        platform: dto.platform,
        externalChatId,
        externalThreadId,
        userId: identity.platformUserId,
        message: pipeline.cleanedMessage,
        fencedMessage: pipeline.fencedMessage ?? undefined,
        isGroupChat: pipeline.isGroupChat,
        trustTier: pipeline.trustTier,
        ...(effectivePolicy.trustLockdown
          ? { trustLockdownPolicy: effectivePolicy.trustLockdown }
          : {}),
        ...(externalMessageId ? { externalMessageId } : {}),
      });

      if (routed.lockdownDowngraded) {
        return {
          ...baseResult,
          lockdownDowngraded: true,
          lockdownReason: routed.lockdownReason,
        };
      }

      if (
        routed.action === "dispatched" ||
        routed.action === "dispatch_port_unwired"
      ) {
        return {
          ...baseResult,
          routeDispatch: {
            mode: "employee_chat",
            action: routed.action,
            routeRuleId: routed.route.rule?.id ?? null,
            employeeId: routed.route.rule?.employeeId ?? null,
            sessionId: routed.sessionId ?? null,
            reusedSession: Boolean(routed.reusedSession),
            dispatchStatus: routed.dispatchStatus ?? null,
            externalChatId,
            externalThreadId,
          },
        };
      }
    }

    return baseResult;
  }
}
