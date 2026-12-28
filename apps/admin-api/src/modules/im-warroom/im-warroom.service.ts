// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1435 > 900、verifyCardDecision@L850 函数体 438 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { type FindOptionsWhere, In, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import {
  isProjectRole,
  ProjectMember,
} from "../project/entities/project-member.entity";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateImWarRoomBindingDto,
  DEFAULT_CARD_TTL_SECONDS,
  DEFAULT_LIST_LIMIT,
  DeleteImWarRoomBindingResponseDto,
  ImWarRoomBindingListResponseDto,
  ImWarRoomBindingViewDto,
  ImWarRoomCardActionListResponseDto,
  ImWarRoomCardActionViewDto,
  ListImWarRoomBindingsQueryDto,
  ListImWarRoomCardActionsQueryDto,
  MAX_ACTOR_IM_USER_ID_LENGTH,
  MAX_CARD_SUMMARY_LENGTH,
  MAX_CARD_TITLE_LENGTH,
  MAX_CARD_TTL_SECONDS,
  MAX_CHANNEL_ID_LENGTH,
  MAX_CHANNEL_NAME_LENGTH,
  MAX_LIST_LIMIT,
  MAX_SIMULATE_MESSAGES,
  MAX_THREAD_KEY_LENGTH,
  MIN_CARD_TTL_SECONDS,
  PreviewImWarRoomCardDto,
  PreviewImWarRoomCardResponseDto,
  SimulateImWarRoomBufferDto,
  SimulateImWarRoomBufferResponseDto,
  toImWarRoomBindingView,
  toImWarRoomCardActionView,
  UpdateImWarRoomBindingDto,
  VerifyImWarRoomCardDecisionDto,
  VerifyImWarRoomCardDecisionResponseDto,
  type ImWarRoomVerifyFailureReason,
} from "./dto/im-warroom.dto";
import {
  IM_WARROOM_CARD_DECISIONS,
  IM_WARROOM_SUBMITTABLE_DECISIONS,
  ImWarRoomCardAction,
  type ImWarRoomCardDecision,
  type ImWarRoomSubmittableDecision,
} from "./entities/im-warroom-card-action.entity";
import {
  DEFAULT_DEBOUNCE_WINDOW_MS,
  DEFAULT_MAX_BATCH_MESSAGES,
  IM_WARROOM_PLATFORMS,
  ImWarRoomChannelBinding,
  MAX_BATCH_MESSAGES_CAP,
  MAX_DEBOUNCE_WINDOW_MS,
  MIN_DEBOUNCE_WINDOW_MS,
  MIN_MAX_BATCH_MESSAGES,
  type ImWarRoomPlatform,
} from "./entities/im-warroom-channel-binding.entity";
import {
  buildInteractiveApprovalCard,
  correlateAndBufferImMessages,
  generateCardActionNonce,
  IM_WARROOM_RISK_LEVELS,
  scrubSingleLineValue,
  signCardActionNonce,
  stableJsonStringify,
  verifyCardActionNonce,
  type ImWarRoomRiskLevel,
} from "./im-warroom.util";

export const IM_WARROOM_AUDIT_RESOURCE = "im_warroom" as const;

export const IM_WARROOM_AUDIT_ACTIONS = {
  bindingCreate: "im_warroom.binding_create",
  bindingUpdate: "im_warroom.binding_update",
  bindingDelete: "im_warroom.binding_delete",
  cardDecision: "im_warroom.card_decision",
} as const;

/** 可选 DI 令牌：单测可注入确定性签名密钥，生产从 ConfigService 派生。 */
export const IM_WARROOM_SIGNING_SECRET = Symbol("IM_WARROOM_SIGNING_SECRET");

const NONCE_FORMAT_RE = /^[a-zA-Z0-9._:-]{8,96}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const DERIVED_SECRET_DOMAIN = "autocodeflow:im-warroom:card-action:v1";

interface ResolvedActor {
  userId: number;
  username: string;
  isAdmin: boolean;
}

export interface IssueApprovalCardActionInput {
  platform: ImWarRoomPlatform;
  channelId: string;
  bindingId?: string | null;
  threadKey?: string | null;
  approvalId?: string | null;
  title: string;
  summary: string;
  riskLevel?: ImWarRoomRiskLevel;
  ttlSeconds?: number;
}

export interface IssuedApprovalCardActionResult {
  cardAction: ImWarRoomCardActionViewDto;
  preview: PreviewImWarRoomCardResponseDto;
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as { code?: unknown; driverError?: { code?: unknown } };
  return record.code === "23505" || record.driverError?.code === "23505";
}

/**
 * IM War-Room 通道防抖缓冲绑定、突发线程关联与交互式审批卡片服务（借鉴 R1 + R6）。
 *
 * 安全不变量：
 *  - 新建通道绑定缺省 `enabled: false`、`allowInteractiveApprovals: false`（安全优先）；
 *  - 非管理员读面严格按创建人 (`createdBy`) 或所属项目 (`project_members`) 隔离，未授权返回 404 避免存在性探测；
 *  - `simulateBuffer` 与 `previewCard` 为严格零写入干跑，绝不写库、不发外部请求；
 *  - `verifyCardDecision` 采用常数时间 HMAC-SHA256 校验、TTL 过期校验与条件原子更新单次防重放，
 *    全路径写入 `im_warroom.card_decision` 审计记录。
 */
@Injectable()
export class ImWarRoomService {
  private readonly logger = new Logger(ImWarRoomService.name);
  private readonly ephemeralFallbackKey = randomBytes(32).toString("hex");

  constructor(
    @InjectRepository(ImWarRoomChannelBinding)
    private readonly bindings: Repository<ImWarRoomChannelBinding>,
    @InjectRepository(ImWarRoomCardAction)
    private readonly cardActions: Repository<ImWarRoomCardAction>,
    @InjectRepository(ProjectMember)
    private readonly projectMembers: Repository<ProjectMember>,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly configService?: ConfigService | null,
    @Optional()
    @Inject(IM_WARROOM_SIGNING_SECRET)
    private readonly injectedSigningSecret?: string | null,
  ) {}

  // ─── Channel Bindings CRUD ────────────────────────────────────────────────

  async listBindings(
    user: RequestUser,
    query: ListImWarRoomBindingsQueryDto = {},
  ): Promise<ImWarRoomBindingListResponseDto> {
    const actor = this.resolveActor(user);
    const platform =
      query.platform !== undefined && (query.platform as string) !== ""
        ? this.assertValidPlatform(query.platform)
        : undefined;
    const projectId =
      query.projectId !== undefined && query.projectId !== ""
        ? this.requireUuid(query.projectId, "projectId")
        : undefined;
    const warRoomId =
      query.warRoomId !== undefined && query.warRoomId !== ""
        ? this.requireUuid(query.warRoomId, "warRoomId")
        : undefined;
    const limit = this.normalizeListLimit(query.limit);
    const search =
      typeof query.search === "string" ? query.search.trim().toLowerCase() : "";

    const baseWhere: FindOptionsWhere<ImWarRoomChannelBinding> = {};
    if (platform) baseWhere.platform = platform;
    if (projectId) baseWhere.projectId = projectId;
    if (warRoomId) baseWhere.warRoomId = warRoomId;
    if (typeof query.enabled === "boolean") baseWhere.enabled = query.enabled;

    let where:
      | FindOptionsWhere<ImWarRoomChannelBinding>
      | FindOptionsWhere<ImWarRoomChannelBinding>[];

    if (actor.isAdmin) {
      where = baseWhere;
    } else {
      const memberProjectIds = await this.listUserProjectIds(actor.userId);
      if (projectId) {
        where = memberProjectIds.has(projectId)
          ? baseWhere
          : { ...baseWhere, createdBy: actor.userId };
      } else {
        const clauses: FindOptionsWhere<ImWarRoomChannelBinding>[] = [
          { ...baseWhere, createdBy: actor.userId },
        ];
        if (memberProjectIds.size > 0) {
          clauses.push({
            ...baseWhere,
            projectId: In(Array.from(memberProjectIds)),
          });
        }
        where = clauses;
      }
    }

    if (!search) {
      const [rows, total] = await this.bindings.findAndCount({
        where,
        order: { updatedAt: "DESC", createdAt: "DESC", id: "DESC" },
        take: limit,
      });
      return {
        items: rows.map(toImWarRoomBindingView),
        total,
      };
    }

    const rows = await this.bindings.find({
      where,
      order: { updatedAt: "DESC", createdAt: "DESC", id: "DESC" },
    });
    const matched = rows.filter(
      (row) =>
        row.channelName.toLowerCase().includes(search) ||
        row.channelId.toLowerCase().includes(search),
    );
    return {
      items: matched.slice(0, limit).map(toImWarRoomBindingView),
      total: matched.length,
    };
  }

  async createBinding(
    dto: CreateImWarRoomBindingDto,
    user: RequestUser,
  ): Promise<ImWarRoomBindingViewDto> {
    const actor = this.resolveActor(user);

    const platform = this.assertValidPlatform(dto.platform);
    const channelId = this.requireScrubbedField(
      dto.channelId,
      "channelId",
      MAX_CHANNEL_ID_LENGTH,
    );
    const channelName = this.requireScrubbedField(
      dto.channelName,
      "channelName",
      MAX_CHANNEL_NAME_LENGTH,
    );
    const projectId = this.normalizeOptionalUuid(dto.projectId, "projectId");
    const targetEmployeeId = this.normalizeOptionalUuid(
      dto.targetEmployeeId,
      "targetEmployeeId",
    );
    const warRoomId = this.normalizeOptionalUuid(dto.warRoomId, "warRoomId");
    const enabled = dto.enabled === true;
    const debounceWindowMs = this.normalizeIntRange(
      dto.debounceWindowMs,
      DEFAULT_DEBOUNCE_WINDOW_MS,
      MIN_DEBOUNCE_WINDOW_MS,
      MAX_DEBOUNCE_WINDOW_MS,
      "debounceWindowMs",
    );
    const maxBatchMessages = this.normalizeIntRange(
      dto.maxBatchMessages,
      DEFAULT_MAX_BATCH_MESSAGES,
      MIN_MAX_BATCH_MESSAGES,
      MAX_BATCH_MESSAGES_CAP,
      "maxBatchMessages",
    );
    const requireMention =
      dto.requireMention !== undefined ? dto.requireMention === true : true;
    const allowInteractiveApprovals = dto.allowInteractiveApprovals === true;

    const existing = await this.bindings.findOne({
      where: { platform, channelId },
    });
    if (existing) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `IM war-room channel binding already exists for (${platform}, ${channelId})`,
      });
    }

    const entity = this.bindings.create({
      platform,
      channelId,
      channelName,
      projectId,
      targetEmployeeId,
      warRoomId,
      enabled,
      debounceWindowMs,
      maxBatchMessages,
      requireMention,
      allowInteractiveApprovals,
      createdBy: actor.userId,
    });

    let saved: ImWarRoomChannelBinding;
    try {
      // adr-026-exempt: 新建通道绑定首次落库插入（非读取既有行后回写）
      saved = await this.bindings.save(entity);
    } catch (err: unknown) {
      if (isUniqueConstraintError(err)) {
        throw new AppError("STATUS_CONFLICT", {
          detail: `IM war-room channel binding already exists for (${platform}, ${channelId})`,
        });
      }
      throw err;
    }

    await this.writeAudit({
      userId: actor.userId,
      username: actor.username,
      action: IM_WARROOM_AUDIT_ACTIONS.bindingCreate,
      resource: IM_WARROOM_AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        platform: saved.platform,
        channelId: saved.channelId,
        channelName: saved.channelName,
        projectId: saved.projectId,
        targetEmployeeId: saved.targetEmployeeId,
        warRoomId: saved.warRoomId,
        enabled: saved.enabled,
        debounceWindowMs: saved.debounceWindowMs,
        maxBatchMessages: saved.maxBatchMessages,
        requireMention: saved.requireMention,
        allowInteractiveApprovals: saved.allowInteractiveApprovals,
      },
      result: "success",
    });

    return toImWarRoomBindingView(saved);
  }

  async updateBinding(
    id: string,
    dto: UpdateImWarRoomBindingDto,
    user: RequestUser,
  ): Promise<ImWarRoomBindingViewDto> {
    const actor = this.resolveActor(user);
    const bindingId = this.requireUuid(id, "id");
    const existing = await this.bindings.findOne({ where: { id: bindingId } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `IM war-room channel binding ${bindingId} not found`,
      });
    }

    const nextPlatform =
      dto.platform !== undefined
        ? this.assertValidPlatform(dto.platform)
        : existing.platform;
    const nextChannelId =
      dto.channelId !== undefined
        ? this.requireScrubbedField(
            dto.channelId,
            "channelId",
            MAX_CHANNEL_ID_LENGTH,
          )
        : existing.channelId;
    const nextChannelName =
      dto.channelName !== undefined
        ? this.requireScrubbedField(
            dto.channelName,
            "channelName",
            MAX_CHANNEL_NAME_LENGTH,
          )
        : existing.channelName;
    const nextProjectId =
      dto.projectId !== undefined
        ? this.normalizeOptionalUuid(dto.projectId, "projectId")
        : existing.projectId;
    const nextTargetEmployeeId =
      dto.targetEmployeeId !== undefined
        ? this.normalizeOptionalUuid(dto.targetEmployeeId, "targetEmployeeId")
        : existing.targetEmployeeId;
    const nextWarRoomId =
      dto.warRoomId !== undefined
        ? this.normalizeOptionalUuid(dto.warRoomId, "warRoomId")
        : existing.warRoomId;
    const nextEnabled =
      dto.enabled !== undefined ? dto.enabled === true : existing.enabled;
    const nextDebounceWindowMs =
      dto.debounceWindowMs !== undefined
        ? this.normalizeIntRange(
            dto.debounceWindowMs,
            existing.debounceWindowMs,
            MIN_DEBOUNCE_WINDOW_MS,
            MAX_DEBOUNCE_WINDOW_MS,
            "debounceWindowMs",
          )
        : existing.debounceWindowMs;
    const nextMaxBatchMessages =
      dto.maxBatchMessages !== undefined
        ? this.normalizeIntRange(
            dto.maxBatchMessages,
            existing.maxBatchMessages,
            MIN_MAX_BATCH_MESSAGES,
            MAX_BATCH_MESSAGES_CAP,
            "maxBatchMessages",
          )
        : existing.maxBatchMessages;
    const nextRequireMention =
      dto.requireMention !== undefined
        ? dto.requireMention === true
        : existing.requireMention;
    const nextAllowInteractiveApprovals =
      dto.allowInteractiveApprovals !== undefined
        ? dto.allowInteractiveApprovals === true
        : existing.allowInteractiveApprovals;

    if (
      nextPlatform !== existing.platform ||
      nextChannelId !== existing.channelId
    ) {
      const conflict = await this.bindings.findOne({
        where: { platform: nextPlatform, channelId: nextChannelId },
      });
      if (conflict && conflict.id !== existing.id) {
        throw new AppError("STATUS_CONFLICT", {
          detail: `IM war-room channel binding already exists for (${nextPlatform}, ${nextChannelId})`,
        });
      }
    }

    const patch: Partial<ImWarRoomChannelBinding> = {
      platform: nextPlatform,
      channelId: nextChannelId,
      channelName: nextChannelName,
      projectId: nextProjectId,
      targetEmployeeId: nextTargetEmployeeId,
      warRoomId: nextWarRoomId,
      enabled: nextEnabled,
      debounceWindowMs: nextDebounceWindowMs,
      maxBatchMessages: nextMaxBatchMessages,
      requireMention: nextRequireMention,
      allowInteractiveApprovals: nextAllowInteractiveApprovals,
    };

    try {
      // adr-026-exempt: 管理员显式编辑通道绑定配置，无状态机前置条件
      await this.bindings.update({ id: existing.id }, patch);
    } catch (err: unknown) {
      if (isUniqueConstraintError(err)) {
        throw new AppError("STATUS_CONFLICT", {
          detail: `IM war-room channel binding already exists for (${nextPlatform}, ${nextChannelId})`,
        });
      }
      throw err;
    }

    const refreshed =
      (await this.bindings.findOne({ where: { id: existing.id } })) ??
      Object.assign({}, existing, patch);

    const changedFields = Object.keys(dto).filter(
      (key) => (dto as Record<string, unknown>)[key] !== undefined,
    );

    await this.writeAudit({
      userId: actor.userId,
      username: actor.username,
      action: IM_WARROOM_AUDIT_ACTIONS.bindingUpdate,
      resource: IM_WARROOM_AUDIT_RESOURCE,
      resourceId: existing.id,
      detail: {
        platform: refreshed.platform,
        channelId: refreshed.channelId,
        enabled: refreshed.enabled,
        allowInteractiveApprovals: refreshed.allowInteractiveApprovals,
        changedFields,
      },
      result: "success",
    });

    return toImWarRoomBindingView(refreshed);
  }

  async deleteBinding(
    id: string,
    user: RequestUser,
  ): Promise<DeleteImWarRoomBindingResponseDto> {
    const actor = this.resolveActor(user);
    const bindingId = this.requireUuid(id, "id");
    const existing = await this.bindings.findOne({ where: { id: bindingId } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `IM war-room channel binding ${bindingId} not found`,
      });
    }

    await this.bindings.delete({ id: existing.id });

    await this.writeAudit({
      userId: actor.userId,
      username: actor.username,
      action: IM_WARROOM_AUDIT_ACTIONS.bindingDelete,
      resource: IM_WARROOM_AUDIT_RESOURCE,
      resourceId: existing.id,
      detail: {
        platform: existing.platform,
        channelId: existing.channelId,
        channelName: existing.channelName,
      },
      result: "success",
    });

    return {
      deleted: true,
      id: existing.id,
    };
  }

  // ─── Zero-Write Burst Correlation Simulator ───────────────────────────────

  async simulateBuffer(
    id: string,
    dto: SimulateImWarRoomBufferDto,
    user: RequestUser,
  ): Promise<SimulateImWarRoomBufferResponseDto> {
    const actor = this.resolveActor(user);
    const bindingId = this.requireUuid(id, "id");
    const binding = await this.findVisibleBindingOrThrow(actor, bindingId);

    if (
      !Array.isArray(dto.messages) ||
      dto.messages.length === 0 ||
      dto.messages.length > MAX_SIMULATE_MESSAGES
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `messages must contain between 1 and ${MAX_SIMULATE_MESSAGES} items`,
      });
    }

    const debounceWindowMs = this.normalizeIntRange(
      dto.debounceWindowMs,
      binding.debounceWindowMs,
      MIN_DEBOUNCE_WINDOW_MS,
      MAX_DEBOUNCE_WINDOW_MS,
      "debounceWindowMs",
    );
    const maxBatchMessages = this.normalizeIntRange(
      dto.maxBatchMessages,
      binding.maxBatchMessages,
      MIN_MAX_BATCH_MESSAGES,
      MAX_BATCH_MESSAGES_CAP,
      "maxBatchMessages",
    );
    const requireMention =
      dto.requireMention !== undefined
        ? dto.requireMention === true
        : Boolean(binding.requireMention);

    const normalizedInputs = dto.messages.map((m, idx) => {
      if (
        typeof m.timestampMs !== "number" ||
        !Number.isFinite(m.timestampMs) ||
        m.timestampMs < 0
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `messages[${idx}].timestampMs must be a non-negative finite number`,
        });
      }
      return {
        id: m.id,
        senderId: m.senderId,
        senderName: m.senderName,
        channelId:
          typeof m.channelId === "string" && m.channelId.trim().length > 0
            ? m.channelId
            : binding.channelId,
        threadKey: m.threadKey ?? null,
        text: typeof m.text === "string" ? m.text : "",
        timestampMs: m.timestampMs,
        mentionsBot: m.mentionsBot,
      };
    });

    const result = correlateAndBufferImMessages(normalizedInputs, {
      debounceWindowMs,
      maxBatchMessages,
      requireMention,
      botHandle: dto.botHandle ?? null,
    });

    return {
      bindingId: binding.id,
      platform: binding.platform,
      channelId: binding.channelId,
      channelName: binding.channelName,
      totalInputMessages: result.totalInputMessages,
      keptMessageCount: result.keptMessageCount,
      droppedUnmentionedCount: result.droppedUnmentionedCount,
      secretsRedactedCount: result.secretsRedactedCount,
      fenceEscapesNeutralized: result.fenceEscapesNeutralized,
      config: result.config,
      batches: result.batches,
    };
  }

  // ─── Zero-Write Interactive Approval Card Preview ─────────────────────────

  async previewCard(
    dto: PreviewImWarRoomCardDto,
    user: RequestUser,
  ): Promise<PreviewImWarRoomCardResponseDto> {
    const actor = this.resolveActor(user);

    let binding: ImWarRoomChannelBinding | null = null;
    if (dto.bindingId !== undefined && dto.bindingId !== null) {
      const bindingId = this.requireUuid(dto.bindingId, "bindingId");
      binding = await this.findVisibleBindingOrThrow(actor, bindingId);
    }

    const platform =
      dto.platform !== undefined
        ? this.assertValidPlatform(dto.platform)
        : binding?.platform;
    if (!platform) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "platform is required when bindingId is not provided",
      });
    }

    const channelId =
      typeof dto.channelId === "string" && dto.channelId.trim().length > 0
        ? this.requireScrubbedField(
            dto.channelId,
            "channelId",
            MAX_CHANNEL_ID_LENGTH,
          )
        : (binding?.channelId ?? "preview-channel");

    const threadKey =
      dto.threadKey !== undefined && dto.threadKey !== null
        ? scrubSingleLineValue(dto.threadKey, MAX_THREAD_KEY_LENGTH) || null
        : null;
    const approvalId = this.normalizeOptionalUuid(dto.approvalId, "approvalId");
    const riskLevel = this.normalizeRiskLevel(dto.riskLevel);
    const ttlSeconds = this.normalizeIntRange(
      dto.ttlSeconds,
      DEFAULT_CARD_TTL_SECONDS,
      MIN_CARD_TTL_SECONDS,
      MAX_CARD_TTL_SECONDS,
      "ttlSeconds",
    );

    const title = this.requireText(dto.title, "title", MAX_CARD_TITLE_LENGTH);
    const summary = this.requireText(
      dto.summary,
      "summary",
      MAX_CARD_SUMMARY_LENGTH,
    );

    const actionNonce = generateCardActionNonce();
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const secret = this.resolveSigningSecret();
    const hmacSignature = signCardActionNonce({
      actionNonce,
      approvalId,
      platform,
      channelId,
      expiresAt,
      secret,
    });

    const built = buildInteractiveApprovalCard({
      platform,
      approvalId,
      title,
      summary,
      riskLevel,
      actionNonce,
      hmacSignature,
      expiresAt,
    });

    return {
      platform: built.platform,
      format: built.format,
      bindingId: binding?.id ?? null,
      channelId,
      threadKey,
      approvalId: built.approvalId,
      title: built.title,
      summary: built.summary,
      riskLevel: built.riskLevel,
      actionNonce: built.actionNonce,
      hmacSignature: built.hmacSignature,
      expiresAt: built.expiresAt,
      secretsRedacted: built.secretsRedacted,
      payloadSha256: built.payloadSha256,
      cardPayload: built.cardPayload,
    };
  }

  /**
   * 服务端持久化签发交互式审批卡片动作行（供上游审批/值班派发链调用，初始态 `pending`）。
   */
  async issueApprovalCardAction(
    input: IssueApprovalCardActionInput,
  ): Promise<IssuedApprovalCardActionResult> {
    const platform = this.assertValidPlatform(input.platform);
    const channelId = this.requireScrubbedField(
      input.channelId,
      "channelId",
      MAX_CHANNEL_ID_LENGTH,
    );
    const bindingId = this.normalizeOptionalUuid(input.bindingId, "bindingId");
    const approvalId = this.normalizeOptionalUuid(
      input.approvalId,
      "approvalId",
    );
    const threadKey =
      input.threadKey !== undefined && input.threadKey !== null
        ? scrubSingleLineValue(input.threadKey, MAX_THREAD_KEY_LENGTH) || null
        : null;
    const riskLevel = this.normalizeRiskLevel(input.riskLevel);
    const ttlSeconds = this.normalizeIntRange(
      input.ttlSeconds,
      DEFAULT_CARD_TTL_SECONDS,
      MIN_CARD_TTL_SECONDS,
      MAX_CARD_TTL_SECONDS,
      "ttlSeconds",
    );
    const title = this.requireText(input.title, "title", MAX_CARD_TITLE_LENGTH);
    const summary = this.requireText(
      input.summary,
      "summary",
      MAX_CARD_SUMMARY_LENGTH,
    );

    const actionNonce = generateCardActionNonce();
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const secret = this.resolveSigningSecret();
    const hmacSignature = signCardActionNonce({
      actionNonce,
      approvalId,
      platform,
      channelId,
      expiresAt,
      secret,
    });

    const built = buildInteractiveApprovalCard({
      platform,
      approvalId,
      title,
      summary,
      riskLevel,
      actionNonce,
      hmacSignature,
      expiresAt,
    });

    const entity = this.cardActions.create({
      bindingId,
      approvalId: built.approvalId,
      platform: built.platform,
      channelId,
      threadKey,
      actionNonce: built.actionNonce,
      decision: "pending",
      actorImUserId: null,
      actorUserId: null,
      payloadSha256: built.payloadSha256,
      expiresAt,
      decidedAt: null,
    });

    // adr-026-exempt: 新签发交互式卡片动作首次落库插入（全局唯一 action_nonce）
    const saved = await this.cardActions.save(entity);

    return {
      cardAction: toImWarRoomCardActionView(saved),
      preview: {
        platform: built.platform,
        format: built.format,
        bindingId,
        channelId,
        threadKey,
        approvalId: built.approvalId,
        title: built.title,
        summary: built.summary,
        riskLevel: built.riskLevel,
        actionNonce: built.actionNonce,
        hmacSignature: built.hmacSignature,
        expiresAt: built.expiresAt,
        secretsRedacted: built.secretsRedacted,
        payloadSha256: built.payloadSha256,
        cardPayload: built.cardPayload,
      },
    };
  }

  // ─── Interactive Card Audit Ledger & Constant-Time Anti-Replay Verify ─────

  async listCardActions(
    query: ListImWarRoomCardActionsQueryDto = {},
  ): Promise<ImWarRoomCardActionListResponseDto> {
    const where: FindOptionsWhere<ImWarRoomCardAction> = {};
    if (query.platform !== undefined && (query.platform as string) !== "") {
      where.platform = this.assertValidPlatform(query.platform);
    }
    if (query.decision !== undefined && (query.decision as string) !== "") {
      where.decision = this.assertValidDecision(query.decision);
    }
    if (query.bindingId !== undefined && query.bindingId !== "") {
      where.bindingId = this.requireUuid(query.bindingId, "bindingId");
    }
    if (query.approvalId !== undefined && query.approvalId !== "") {
      where.approvalId = this.requireUuid(query.approvalId, "approvalId");
    }
    const limit = this.normalizeListLimit(query.limit);

    const [rows, total] = await this.cardActions.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      take: limit,
    });

    return {
      items: rows.map(toImWarRoomCardActionView),
      total,
    };
  }

  async verifyCardDecision(
    rawNonce: string,
    dto: VerifyImWarRoomCardDecisionDto,
    user: RequestUser,
    now: Date = new Date(),
  ): Promise<VerifyImWarRoomCardDecisionResponseDto> {
    const actor = this.resolveActor(user);
    const actionNonce = this.requireValidNonce(rawNonce);
    const decision = this.assertSubmittableDecision(dto.decision);
    if (
      typeof dto.hmacSignature !== "string" ||
      dto.hmacSignature.trim().length === 0
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "hmacSignature must be a non-empty string",
      });
    }
    const actorImUserId =
      dto.actorImUserId !== undefined && dto.actorImUserId !== null
        ? scrubSingleLineValue(
            dto.actorImUserId,
            MAX_ACTOR_IM_USER_ID_LENGTH,
          ) || null
        : null;

    const verifiedAt = now.toISOString();
    const secret = this.resolveSigningSecret();

    const existing = await this.cardActions.findOne({
      where: { actionNonce },
    });

    // 分支 A：数据库中已有该 nonce 的账本行（预签发 pending 或已裁决/已过期重放）
    if (existing) {
      if (existing.bindingId && !actor.isAdmin) {
        const visible = await this.isBindingVisibleToActor(
          actor,
          existing.bindingId,
        );
        if (!visible) {
          await this.auditCardDecision({
            actor,
            actionNonce,
            decision: existing.decision,
            result: "failure",
            reason: "binding_forbidden",
            bindingId: existing.bindingId,
            platform: existing.platform,
            channelId: existing.channelId,
          });
          return {
            verified: false,
            replayed: false,
            expired: false,
            reason: "binding_forbidden",
            actionNonce,
            decision: existing.decision,
            verifiedAt,
            cardAction: null,
          };
        }
      }

      const verifyRes = verifyCardActionNonce({
        actionNonce,
        approvalId: existing.approvalId,
        platform: existing.platform,
        channelId: existing.channelId,
        expiresAt: existing.expiresAt,
        hmacSignature: dto.hmacSignature,
        secret,
        nowMs: now.getTime(),
      });

      // 伪造签名一律先拒，不泄露状态或过期信息。
      if (!verifyRes.valid && verifyRes.reason === "signature_mismatch") {
        await this.auditCardDecision({
          actor,
          actionNonce,
          decision: existing.decision,
          result: "failure",
          reason: "signature_mismatch",
          bindingId: existing.bindingId,
          platform: existing.platform,
          channelId: existing.channelId,
        });
        return {
          verified: false,
          replayed: false,
          expired: false,
          reason: "signature_mismatch",
          actionNonce,
          decision: existing.decision,
          verifiedAt,
          cardAction: null,
        };
      }

      // 终态行再次提交 -> 单次防重放拦截（或已过期拦截）。
      if (existing.decision !== "pending") {
        const isExpired = existing.decision === "expired";
        const reason: ImWarRoomVerifyFailureReason = isExpired
          ? "expired"
          : "replayed";
        await this.auditCardDecision({
          actor,
          actionNonce,
          decision: existing.decision,
          result: "failure",
          reason,
          bindingId: existing.bindingId,
          platform: existing.platform,
          channelId: existing.channelId,
        });
        return {
          verified: false,
          replayed: !isExpired,
          expired: isExpired,
          reason,
          actionNonce,
          decision: existing.decision,
          verifiedAt,
          cardAction: toImWarRoomCardActionView(existing),
        };
      }

      // 签名合法但已超 TTL -> 条件落态 expired。
      if (verifyRes.expired) {
        await this.cardActions
          .createQueryBuilder()
          .update(ImWarRoomCardAction)
          .set({ decision: "expired" })
          .where("action_nonce = :nonce AND decision = :pending", {
            nonce: actionNonce,
            pending: "pending",
          })
          .execute();

        const refreshed =
          (await this.cardActions.findOne({ where: { actionNonce } })) ??
          Object.assign({}, existing, { decision: "expired" as const });

        await this.auditCardDecision({
          actor,
          actionNonce,
          decision: refreshed.decision,
          result: "failure",
          reason: "expired",
          bindingId: refreshed.bindingId,
          platform: refreshed.platform,
          channelId: refreshed.channelId,
        });

        return {
          verified: false,
          replayed: false,
          expired: true,
          reason: "expired",
          actionNonce,
          decision: refreshed.decision,
          verifiedAt,
          cardAction: toImWarRoomCardActionView(refreshed),
        };
      }

      // 原子条件写：仅当行仍处于 pending 且未过期时落终态，并发重放输家返回 affected=0。
      const updateResult = await this.cardActions
        .createQueryBuilder()
        .update(ImWarRoomCardAction)
        .set({
          decision,
          actorImUserId,
          actorUserId: actor.userId,
          decidedAt: now,
        })
        .where(
          "action_nonce = :nonce AND decision = :pending AND expires_at > :now",
          {
            nonce: actionNonce,
            pending: "pending",
            now,
          },
        )
        .execute();

      const updated = await this.cardActions.findOne({
        where: { actionNonce },
      });

      if ((updateResult.affected ?? 0) === 0) {
        const currentDecision = updated?.decision ?? existing.decision;
        const isExpired = currentDecision === "expired";
        const reason: ImWarRoomVerifyFailureReason = isExpired
          ? "expired"
          : "replayed";
        await this.auditCardDecision({
          actor,
          actionNonce,
          decision: currentDecision,
          result: "failure",
          reason,
          bindingId: existing.bindingId,
          platform: existing.platform,
          channelId: existing.channelId,
        });
        return {
          verified: false,
          replayed: !isExpired,
          expired: isExpired,
          reason,
          actionNonce,
          decision: currentDecision,
          verifiedAt,
          cardAction: updated ? toImWarRoomCardActionView(updated) : null,
        };
      }

      const finalRow =
        updated ??
        Object.assign({}, existing, {
          decision,
          actorImUserId,
          actorUserId: actor.userId,
          decidedAt: now,
        });

      await this.auditCardDecision({
        actor,
        actionNonce,
        decision: finalRow.decision,
        result: "success",
        reason: null,
        bindingId: finalRow.bindingId,
        platform: finalRow.platform,
        channelId: finalRow.channelId,
        approvalId: finalRow.approvalId,
      });

      return {
        verified: true,
        replayed: false,
        expired: false,
        reason: null,
        actionNonce,
        decision: finalRow.decision,
        verifiedAt,
        cardAction: toImWarRoomCardActionView(finalRow),
      };
    }

    // 分支 B：无预落库行（例如验证来自零写入 `cards/preview` 签发的 nonce）
    if (!dto.platform || !dto.channelId || !dto.expiresAt) {
      await this.auditCardDecision({
        actor,
        actionNonce,
        decision: "pending",
        result: "failure",
        reason: "not_found",
      });
      return {
        verified: false,
        replayed: false,
        expired: false,
        reason: "not_found",
        actionNonce,
        decision: "pending",
        verifiedAt,
        cardAction: null,
      };
    }

    const platform = this.assertValidPlatform(dto.platform);
    const channelId = this.requireScrubbedField(
      dto.channelId,
      "channelId",
      MAX_CHANNEL_ID_LENGTH,
    );
    const approvalId = this.normalizeOptionalUuid(dto.approvalId, "approvalId");
    const bindingId = this.normalizeOptionalUuid(dto.bindingId, "bindingId");
    const threadKey =
      dto.threadKey !== undefined && dto.threadKey !== null
        ? scrubSingleLineValue(dto.threadKey, MAX_THREAD_KEY_LENGTH) || null
        : null;

    if (bindingId && !actor.isAdmin) {
      const visible = await this.isBindingVisibleToActor(actor, bindingId);
      if (!visible) {
        await this.auditCardDecision({
          actor,
          actionNonce,
          decision: "pending",
          result: "failure",
          reason: "binding_forbidden",
          bindingId,
          platform,
          channelId,
        });
        return {
          verified: false,
          replayed: false,
          expired: false,
          reason: "binding_forbidden",
          actionNonce,
          decision: "pending",
          verifiedAt,
          cardAction: null,
        };
      }
    }

    const expiresMs = Date.parse(dto.expiresAt);
    if (!Number.isFinite(expiresMs)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "expiresAt must be a valid ISO-8601 date",
      });
    }
    const expiresAt = new Date(expiresMs);

    const verifyRes = verifyCardActionNonce({
      actionNonce,
      approvalId,
      platform,
      channelId,
      expiresAt,
      hmacSignature: dto.hmacSignature,
      secret,
      nowMs: now.getTime(),
    });

    if (!verifyRes.valid) {
      const failureReason: ImWarRoomVerifyFailureReason =
        verifyRes.reason ?? "signature_mismatch";
      const resultDecision: ImWarRoomCardDecision = verifyRes.expired
        ? "expired"
        : "pending";
      await this.auditCardDecision({
        actor,
        actionNonce,
        decision: resultDecision,
        result: "failure",
        reason: failureReason,
        bindingId,
        platform,
        channelId,
        approvalId,
      });
      return {
        verified: false,
        replayed: false,
        expired: verifyRes.expired,
        reason: failureReason,
        actionNonce,
        decision: resultDecision,
        verifiedAt,
        cardAction: null,
      };
    }

    const payloadSha256 =
      typeof dto.payloadSha256 === "string" &&
      SHA256_HEX_RE.test(dto.payloadSha256.trim())
        ? dto.payloadSha256.trim().toLowerCase()
        : createHash("sha256")
            .update(
              stableJsonStringify({
                actionNonce,
                approvalId,
                platform,
                channelId,
                expiresAt: expiresAt.toISOString(),
              }),
              "utf8",
            )
            .digest("hex");

    const entity = this.cardActions.create({
      bindingId,
      approvalId,
      platform,
      channelId,
      threadKey,
      actionNonce,
      decision,
      actorImUserId,
      actorUserId: actor.userId,
      payloadSha256,
      expiresAt,
      decidedAt: now,
    });

    let saved: ImWarRoomCardAction;
    try {
      // adr-026-exempt: 首次消费预览签发 nonce 插入唯一账本行（并发重复由 action_nonce 唯一约束拦截）
      saved = await this.cardActions.save(entity);
    } catch (err: unknown) {
      if (isUniqueConstraintError(err)) {
        const raced = await this.cardActions.findOne({
          where: { actionNonce },
        });
        await this.auditCardDecision({
          actor,
          actionNonce,
          decision: raced?.decision ?? decision,
          result: "failure",
          reason: "replayed",
          bindingId,
          platform,
          channelId,
          approvalId,
        });
        return {
          verified: false,
          replayed: true,
          expired: false,
          reason: "replayed",
          actionNonce,
          decision: raced?.decision ?? decision,
          verifiedAt,
          cardAction: raced ? toImWarRoomCardActionView(raced) : null,
        };
      }
      throw err;
    }

    await this.auditCardDecision({
      actor,
      actionNonce,
      decision: saved.decision,
      result: "success",
      reason: null,
      bindingId: saved.bindingId,
      platform: saved.platform,
      channelId: saved.channelId,
      approvalId: saved.approvalId,
    });

    return {
      verified: true,
      replayed: false,
      expired: false,
      reason: null,
      actionNonce,
      decision: saved.decision,
      verifiedAt,
      cardAction: toImWarRoomCardActionView(saved),
    };
  }

  // ─── Internal Security & Validation Helpers ───────────────────────────────

  private resolveActor(user: RequestUser | null | undefined): ResolvedActor {
    if (!user) {
      throw new AppError("STATUS_UNAUTHORIZED", {
        detail: "Authentication required",
      });
    }
    if (isApiKeyUser(user)) {
      if (
        typeof user.userId !== "number" ||
        !Number.isInteger(user.userId) ||
        user.userId <= 0
      ) {
        throw new AppError("STATUS_UNAUTHORIZED", {
          detail: "Invalid API key principal",
        });
      }
      return {
        userId: user.userId,
        username: `apikey:${user.keyPrefix}`,
        isAdmin: false,
      };
    }
    if (
      typeof user.id !== "number" ||
      !Number.isInteger(user.id) ||
      user.id <= 0
    ) {
      throw new AppError("STATUS_UNAUTHORIZED", {
        detail: "Invalid authenticated user",
      });
    }
    return {
      userId: user.id,
      username: user.username,
      isAdmin: user.role === UserRole.ADMIN,
    };
  }

  private async listUserProjectIds(userId: number): Promise<Set<string>> {
    try {
      const rows = await this.projectMembers.find({ where: { userId } });
      return new Set(
        rows
          .filter((row) => isProjectRole(row.role))
          .map((row) => row.projectId),
      );
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Project membership listing failed (fail-closed) for user ${userId}: ${safeErr}`,
      );
      return new Set();
    }
  }

  private async isBindingVisibleToActor(
    actor: ResolvedActor,
    bindingId: string,
  ): Promise<boolean> {
    const binding = await this.bindings.findOne({ where: { id: bindingId } });
    if (!binding) return false;
    if (actor.isAdmin) return true;
    if (binding.createdBy !== null && binding.createdBy === actor.userId) {
      return true;
    }
    if (binding.projectId) {
      const memberProjectIds = await this.listUserProjectIds(actor.userId);
      return memberProjectIds.has(binding.projectId);
    }
    return false;
  }

  private async findVisibleBindingOrThrow(
    actor: ResolvedActor,
    bindingId: string,
  ): Promise<ImWarRoomChannelBinding> {
    const binding = await this.bindings.findOne({ where: { id: bindingId } });
    if (!binding) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `IM war-room channel binding ${bindingId} not found`,
      });
    }
    if (actor.isAdmin) return binding;
    if (binding.createdBy !== null && binding.createdBy === actor.userId) {
      return binding;
    }
    if (binding.projectId) {
      const memberProjectIds = await this.listUserProjectIds(actor.userId);
      if (memberProjectIds.has(binding.projectId)) {
        return binding;
      }
    }
    throw new AppError("STATUS_NOT_FOUND", {
      detail: `IM war-room channel binding ${bindingId} not found`,
    });
  }

  private resolveSigningSecret(): string {
    if (this.injectedSigningSecret && this.injectedSigningSecret.trim()) {
      return this.injectedSigningSecret.trim();
    }
    const callbackSecret = this.configService?.get<string>(
      "APPROVAL_IM_CALLBACK_SECRET",
    );
    if (callbackSecret && callbackSecret.trim()) {
      return createHmac("sha256", callbackSecret.trim())
        .update(DERIVED_SECRET_DOMAIN, "utf8")
        .digest("hex");
    }
    const jwtSecret =
      this.configService?.get<string>("jwt.secret") ??
      this.configService?.get<string>("JWT_SECRET");
    if (jwtSecret && jwtSecret.trim()) {
      return createHmac("sha256", jwtSecret.trim())
        .update(DERIVED_SECRET_DOMAIN, "utf8")
        .digest("hex");
    }
    return this.ephemeralFallbackKey;
  }

  private assertValidPlatform(raw: unknown): ImWarRoomPlatform {
    if (
      typeof raw !== "string" ||
      !(IM_WARROOM_PLATFORMS as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `platform must be one of: ${IM_WARROOM_PLATFORMS.join(", ")}`,
      });
    }
    return raw as ImWarRoomPlatform;
  }

  private assertValidDecision(raw: unknown): ImWarRoomCardDecision {
    if (
      typeof raw !== "string" ||
      !(IM_WARROOM_CARD_DECISIONS as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `decision must be one of: ${IM_WARROOM_CARD_DECISIONS.join(", ")}`,
      });
    }
    return raw as ImWarRoomCardDecision;
  }

  private assertSubmittableDecision(
    raw: unknown,
  ): ImWarRoomSubmittableDecision {
    if (
      typeof raw !== "string" ||
      !(IM_WARROOM_SUBMITTABLE_DECISIONS as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `decision must be one of: ${IM_WARROOM_SUBMITTABLE_DECISIONS.join(", ")}`,
      });
    }
    return raw as ImWarRoomSubmittableDecision;
  }

  private normalizeRiskLevel(raw: unknown): ImWarRoomRiskLevel {
    if (raw === undefined || raw === null || raw === "") return "medium";
    if (
      typeof raw !== "string" ||
      !(IM_WARROOM_RISK_LEVELS as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `riskLevel must be one of: ${IM_WARROOM_RISK_LEVELS.join(", ")}`,
      });
    }
    return raw as ImWarRoomRiskLevel;
  }

  private requireValidNonce(raw: unknown): string {
    if (typeof raw !== "string" || !NONCE_FORMAT_RE.test(raw.trim())) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "nonce must be 8..96 alphanumeric/._:- characters",
      });
    }
    return raw.trim();
  }

  private requireUuid(raw: unknown, field: string): string {
    if (typeof raw !== "string" || !isUuidShape(raw.trim())) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a valid UUID`,
      });
    }
    return raw.trim();
  }

  private normalizeOptionalUuid(raw: unknown, field: string): string | null {
    if (raw === undefined || raw === null || raw === "") return null;
    return this.requireUuid(raw, field);
  }

  private requireScrubbedField(
    raw: unknown,
    field: string,
    maxLength: number,
  ): string {
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a non-empty string`,
      });
    }
    const cleaned = scrubSingleLineValue(raw, maxLength);
    if (!cleaned) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a non-empty string`,
      });
    }
    return cleaned;
  }

  private requireText(raw: unknown, field: string, maxLength: number): string {
    if (typeof raw !== "string" || raw.trim().length === 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a non-empty string`,
      });
    }
    return raw.trim().slice(0, maxLength);
  }

  private normalizeIntRange(
    raw: unknown,
    fallback: number,
    min: number,
    max: number,
    field: string,
  ): number {
    if (raw === undefined || raw === null) return fallback;
    const n = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be an integer between ${min} and ${max}`,
      });
    }
    return n;
  }

  private normalizeListLimit(raw: unknown): number {
    if (raw === undefined || raw === null || raw === "") {
      return DEFAULT_LIST_LIMIT;
    }
    const n = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isInteger(n) || n < 1) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `limit must be an integer between 1 and ${MAX_LIST_LIMIT}`,
      });
    }
    return Math.min(n, MAX_LIST_LIMIT);
  }

  private async auditCardDecision(params: {
    actor: ResolvedActor;
    actionNonce: string;
    decision: ImWarRoomCardDecision;
    result: "success" | "failure";
    reason: ImWarRoomVerifyFailureReason | null;
    bindingId?: string | null;
    platform?: ImWarRoomPlatform;
    channelId?: string;
    approvalId?: string | null;
  }): Promise<void> {
    await this.writeAudit({
      userId: params.actor.userId,
      username: params.actor.username,
      action: IM_WARROOM_AUDIT_ACTIONS.cardDecision,
      resource: IM_WARROOM_AUDIT_RESOURCE,
      resourceId: params.actionNonce,
      detail: {
        actionNonce: params.actionNonce,
        decision: params.decision,
        reason: params.reason,
        bindingId: params.bindingId ?? null,
        platform: params.platform ?? null,
        channelId: params.channelId ?? null,
        approvalId: params.approvalId ?? null,
      },
      result: params.result,
    });
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Failed to write im_warroom audit entry (${payload.action}): ${safeErr}`,
      );
    }
  }
}
