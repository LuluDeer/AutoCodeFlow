import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { randomUUID } from "node:crypto";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { verifyWebhookSignature } from "../../common/utils/webhook-hmac.util";
import { getEnvVar } from "../../config/env";
import { ApprovalCenterService } from "../approval-center/approval-center.service";
import type { ApprovalBinaryDecisionSource } from "../approval-center/approval-center.constants";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ImIdentityService } from "../im-identity/im-identity.service";
import { UsersService } from "../users/users.service";
import { SystemConfigService } from "../config/config.service";
import { ApprovalImCard } from "./entities/approval-im-card.entity";
import { ApprovalImCallbackRecord } from "./entities/approval-im-callback-record.entity";
import { ImCardSender } from "./approval-im.card-sender";
import {
  buildMarkdownFallback,
  buildNativeCard,
  computeBodyDigest,
} from "./approval-im.card-payload";
import { ApprovalImCallbackDto, SendCardDto } from "./dto/approval-im.dto";

/** system_configs 中回调签名密钥的键名（env 优先，DB secret 兜底）。 */
const CALLBACK_SECRET_CONFIG_KEY = "approval-im.callback-secret";

/** 卡片默认有效期（分钟）：24h。 */
const DEFAULT_CARD_TTL_MINUTES = 1440;

/** 回调允许的动作 → 卡片终态。 */
const DECISION_STATUS: Record<"approve" | "deny", "approved" | "denied"> = {
  approve: "approved",
  deny: "denied",
};

/**
 * W3-5 IM 审批交互卡片服务。
 *
 * 安全不变量：
 * - 回调密钥未配置时端点 fail-closed 关闭（503），绝不开放无鉴权审批后门；
 * - 回调操作人外部 id 必须经 `im_identities` 解析到已绑定内部用户，未绑定拒绝（403）；
 * - 决策一律复用 `ApprovalCenterService.batchDecide`：四眼原则 / 权限 / CAS 状态校验
 *   由统一审批中心执行，本服务绝不直接写库把审批改成 granted。
 */
@Injectable()
export class ApprovalImCardService {
  private readonly logger = new Logger(ApprovalImCardService.name);

  constructor(
    @InjectRepository(ApprovalImCard)
    private readonly cardRepo: Repository<ApprovalImCard>,
    @InjectRepository(ApprovalImCallbackRecord)
    private readonly replayRepo: Repository<ApprovalImCallbackRecord>,
    private readonly approvalCenter: ApprovalCenterService,
    private readonly imIdentity: ImIdentityService,
    private readonly usersService: UsersService,
    private readonly cardSender: ImCardSender,
    @Optional()
    private readonly configService?: ConfigService | null,
    @Optional()
    private readonly systemConfig?: SystemConfigService | null,
  ) {}

  // ── 卡片推送 ────────────────────────────────────────────────────────────

  async listCards(): Promise<ApprovalImCard[]> {
    return this.cardRepo.find({ order: { createdAt: "DESC" } });
  }

  /** 读取审批详情 → 构造卡片 → 投递 → 落卡片记录。 */
  async sendCard(dto: SendCardDto): Promise<ApprovalImCard> {
    const item = await this.findApprovalItem(dto.source, dto.id);
    const channel = dto.channel ?? this.resolveDefaultChannel();
    const nonce = randomUUID();
    const ttlMinutes = this.resolveCardTtlMinutes();
    const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);

    const display = {
      title: item.title,
      summary: item.summary,
      nonce,
    };
    const native = buildNativeCard(channel, display);
    const fallback = buildMarkdownFallback(display);

    const delivery: Record<string, string> = {};
    if (native) {
      delivery[channel] = await this.cardSender.send(channel, native);
    } else {
      // 未知渠道走 markdown 降级（发送器按渠道 webhook 解析）。
      delivery[channel] = await this.cardSender.send(channel, {
        msgtype: "markdown",
        markdown: fallback,
      });
    }

    return this.cardRepo.save({
      source: dto.source,
      approvalId: dto.id,
      actionNonce: nonce,
      channel,
      recipient: dto.recipient ?? null,
      title: item.title,
      summary: item.summary,
      status: "pending",
      decisionReason: null,
      delivery,
      expiresAt,
    });
  }

  // ── 回调处置 ────────────────────────────────────────────────────────────

  /**
   * 统一回调入口：验签 → 防重放 → 身份解析 → 复用审批中心决策 → 落账本。
   *
   * @param rawBody 原始请求体（HMAC 计算用）；缺省回落解析后的 DTO。
   */
  async handleCallback(
    dto: ApprovalImCallbackDto,
    rawBody?: Buffer | string,
    signature?: string,
    timestamp?: string,
  ): Promise<{
    replayed: boolean;
    decisionStatus: string;
    message: string;
  }> {
    const secret = await this.resolveCallbackSecret();
    if (!secret) {
      this.logger.error(
        "APPROVAL_IM_CALLBACK_SECRET is not configured — callback endpoint disabled (secure default)",
      );
      throw new AppError(ErrorCode.APPROVAL_IM_CALLBACK_DISABLED);
    }

    const failure = verifyWebhookSignature(
      {
        rawBody: rawBody ? Buffer.from(rawBody) : undefined,
        signature,
        timestamp,
      },
      secret,
    );
    if (failure) {
      this.logger.warn(
        `Approval IM callback: signature verification failed (${failure})`,
      );
      throw new AppError(ErrorCode.APPROVAL_IM_SIGNATURE_INVALID);
    }

    // 动作值可嵌在 `value` 内（部分渠道按钮回调嵌套）。
    const value = (dto.value ?? {}) as Record<string, unknown>;
    const nonce = (dto.nonce || value.nonce) as string;
    const action = dto.action;
    const platform = (
      dto.platform ||
      (value.platform as string) ||
      "feishu"
    ).toString();
    const senderId = (
      dto.senderId ||
      (value.senderId as string) ||
      (value.openId as string)
    )?.toString();

    if (!nonce) throw new AppError(ErrorCode.APPROVAL_IM_CARD_NOT_FOUND);

    // 防重放：同 nonce 已处理过 → 幂等返回原结果，不再重复决策。
    const replay = await this.replayRepo.findOne({
      where: { actionNonce: nonce },
    });
    if (replay) {
      return {
        replayed: true,
        decisionStatus: replay.decisionStatus,
        message: replay.message ?? "already processed",
      };
    }

    const card = await this.cardRepo.findOne({ where: { actionNonce: nonce } });
    if (!card) throw new AppError(ErrorCode.APPROVAL_IM_CARD_NOT_FOUND);
    if (card.expiresAt && new Date(card.expiresAt).getTime() < Date.now()) {
      throw new AppError(ErrorCode.APPROVAL_IM_CARD_EXPIRED);
    }

    if (!senderId) throw new AppError(ErrorCode.APPROVAL_IM_IDENTITY_UNBOUND);

    // 外部 IM 身份 → 内部用户；未绑定 / 未验证一律拒绝，绝不匿名放行。
    const identity = await this.imIdentity.resolveIdentity(platform, senderId);
    const internalUserId = identity?.platformUserId;
    if (!identity || !identity.verified || internalUserId == null) {
      throw new AppError(ErrorCode.APPROVAL_IM_IDENTITY_UNBOUND);
    }
    const user = await this.usersService.findByIdOrNull(internalUserId);
    if (!user || !user.isActive) {
      throw new AppError(ErrorCode.APPROVAL_IM_IDENTITY_UNBOUND);
    }

    // W41 A-1：一律传入由内部用户表解析出的 AuthUser（含真实 role / id），
    // 由 ApprovalCenterService.decideOne 统一做服务层鉴权，IM 群卡片不能绕过角色校验。
    const authUser: AuthUser = {
      id: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
      isActive: user.isActive,
    };

    let decisionStatus: "approved" | "denied" | "failed" = "failed";
    let errorCode: string | null = null;
    let message: string | null = null;

    try {
      const result = await this.approvalCenter.batchDecide(
        authUser,
        {
          decision: action,
          reason: dto.reason,
          items: [
            {
              source: card.source as ApprovalBinaryDecisionSource,
              id: card.approvalId,
            },
          ],
        },
        // E-2：逐条审计的 channel 标注为 IM 回调入口（区别于 web 中心操作）。
        { channel: "im" },
      );
      const item = result.results.find((r) => r.id === card.approvalId);
      if (item?.ok) {
        decisionStatus = DECISION_STATUS[action];
      } else {
        errorCode = item?.errorCode ?? null;
        message = item?.message ?? "decision rejected by approval center";
      }
    } catch (err: unknown) {
      // 审批中心抛出的业务异常（四眼自批 / 已处理 / 权限不足等）如实透传文案。
      message = err instanceof Error ? err.message : String(err);
      errorCode =
        err instanceof AppError
          ? (err.errorCode as string)
          : "APPROVAL_IM_DECISION_FAILED";
    }

    const digest = computeBodyDigest(rawBody ?? dto);
    await this.replayRepo.save({
      cardId: card.id,
      actionNonce: nonce,
      platform,
      externalSenderId: senderId,
      action,
      digest,
      decisionStatus,
      errorCode,
      message,
    });

    // adr-026-exempt: 回调 actionNonce 防重放账本已保证单次裁决，此处按卡片主键回写裁决结果快照
    await this.cardRepo.update(
      { id: card.id },
      {
        status: decisionStatus === "failed" ? "failed" : decisionStatus,
        decisionReason: dto.reason ?? message,
      },
    );

    if (decisionStatus === "failed") {
      throw new AppError(ErrorCode.APPROVAL_IM_DECISION_FAILED, {
        message: message ?? "decision rejected",
      });
    }
    return {
      replayed: false,
      decisionStatus,
      message: decisionStatus === "approved" ? "已批准" : "已驳回",
    };
  }

  // ── 内部辅助 ────────────────────────────────────────────────────────────

  /** 从审批中心聚合列表中定位指定审批单。 */
  private async findApprovalItem(source: string, id: string) {
    const list = await this.approvalCenter.listItems({
      source,
      page: 1,
      pageSize: 50,
    });
    const item = list.items.find((r) => r.id === id);
    if (!item) throw new AppError(ErrorCode.APPROVAL_IM_CARD_NOT_FOUND);
    return item;
  }

  /** 缺省渠道：取首个已保存配置的机器人渠道。 */
  private resolveDefaultChannel(): string {
    // 发送器内部读 store；这里只给顺序偏好，未配置时发送器返回 skipped。
    return "dingtalk";
  }

  private resolveCardTtlMinutes(): number {
    const raw = getEnvVar("APPROVAL_IM_CARD_TTL_MINUTES");
    const parsed = raw ? parseInt(raw, 10) : NaN;
    return Number.isInteger(parsed) && parsed > 0
      ? parsed
      : DEFAULT_CARD_TTL_MINUTES;
  }

  /** 回调签名密钥：ConfigService/env 优先，system_configs secret 兜底；未配置返回空串。 */
  private async resolveCallbackSecret(): Promise<string> {
    const fromEnv =
      this.configService?.get<string>("APPROVAL_IM_CALLBACK_SECRET") ??
      getEnvVar("APPROVAL_IM_CALLBACK_SECRET") ??
      "";
    if (fromEnv) return fromEnv;
    if (this.systemConfig) {
      try {
        const row = await this.systemConfig.findOne(CALLBACK_SECRET_CONFIG_KEY);
        return row?.value ?? "";
      } catch (err: unknown) {
        this.logger.warn(
          `approval-im callback secret lookup failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return "";
  }
}
