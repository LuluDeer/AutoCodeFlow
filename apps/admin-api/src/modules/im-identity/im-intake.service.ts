import { Injectable, Logger, Optional } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { ProjectAccessService } from "../project/project-access.service";
import {
  buildPreview,
  computePolicyGeneration,
  currentPolicySnapshot,
} from "../workbench/preview-validator";
import { ChannelInboundRouterService } from "./channel-inbound-router.service";
import type { ImIntakeDto, ImIntakeResultDto } from "./dto/im-intake.dto";
import {
  CHANNEL_ROUTE_PLATFORMS,
  type ChannelRoutePlatform,
} from "./entities/channel-route-rule.entity";
import { ImIdentityService } from "./im-identity.service";
import { ImPairingService } from "./im-pairing.service";
import { scanImMessage, type ImInjectionScanResult } from "./injection-guard";

const MAX_EXTERNAL_ID_LEN = 160;

/**
 * 可选通道上下文扩展：兼容既有 `ImIntakeDto`，同时支持上层/webhook 透传群聊与线程 ID
 * 以精确命中 `channel_route_rules` 并复用线程绑定会话；未绑定时可透传 `senderDisplay`
 * 用于签发自服务配对码。
 */
export type ImIntakeChannelInput = ImIntakeDto & {
  externalChatId?: string;
  externalThreadId?: string;
  chatId?: string;
  threadId?: string;
  senderDisplay?: string;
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

/** 保持与 `ImIntakeResultDto` 完全兼容，仅在命中 `employee_chat` 路由时附带 `routeDispatch`。 */
export type ImIntakeServiceResult = ImIntakeResultDto & {
  routeDispatch?: ImIntakeRouteDispatchResult;
};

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
 * 一条已验签的 IM 消息 → 注入扫描 → 身份解析与绑定校验 → ProjectRole 校验 →
 * 方案卡预览；若注入了 `ChannelInboundRouterService` 且命中 `employee_chat`
 * 路由规则，则进一步派发双向员工对话并返回 `routeDispatch`；未命中或命中
 * `preview_only` 规则严格保持原有只读方案卡预览行为零回归。
 *
 * 跨模块只 import workbench 的纯函数文件，不 import WorkbenchModule；
 * `ChannelInboundRouterService` 同属 `ImIdentityModule`，无模块环。
 */
@Injectable()
export class ImIntakeService {
  private readonly logger = new Logger(ImIntakeService.name);

  constructor(
    private readonly imIdentity: ImIdentityService,
    private readonly projectAccess: ProjectAccessService,
    @Optional()
    private readonly channelRouter?: ChannelInboundRouterService,
    @Optional()
    private readonly pairingSvc?: ImPairingService,
  ) {}

  async intake(dto: ImIntakeChannelInput): Promise<ImIntakeServiceResult> {
    // ── 1. 注入扫描：CRITICAL 命中即拒绝，且不进入身份解析 ──────────────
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
        const channelId = normalizeOptionalExternalId(
          dto.externalChatId ?? dto.chatId,
        );
        try {
          const issued = await this.pairingSvc.issueOrReusePairingCode(
            dto.platform,
            dto.imSenderId,
            dto.senderDisplay ?? null,
            channelId,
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

    // ── 4. 生成方案卡预览：message 作为 goal 直接复用 workbench 纯函数 ──
    const preview = buildPreview({ goal: dto.message, cadence: dto.cadence });
    const baseResult: ImIntakeResultDto = {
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
    };

    // ── 5. 可选双向员工路由：仅在命中 employee_chat 规则时派发员工对话 ──
    if (this.channelRouter && isChannelRoutePlatform(dto.platform)) {
      const explicitChatId = normalizeOptionalExternalId(
        dto.externalChatId ?? dto.chatId,
      );
      const externalChatId = (explicitChatId ?? dto.imSenderId).slice(
        0,
        MAX_EXTERNAL_ID_LEN,
      );
      const explicitThreadId = normalizeOptionalExternalId(
        dto.externalThreadId ?? dto.threadId,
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
        message: dto.message,
      });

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
