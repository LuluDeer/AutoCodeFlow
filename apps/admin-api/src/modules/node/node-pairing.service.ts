import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  EntityManager,
  FindOptionsWhere,
  In,
  LessThanOrEqual,
  MoreThan,
  Not,
  Repository,
} from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  isUniqueViolation,
  uniqueConstraintName,
} from "../../common/utils/pg-unique-violation.util";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  ApproveNodePairingDto,
  ApproveNodeSurfaceDto,
  CreateNodePairingRequestDto,
  DeclareNodeSurfaceDto,
  ListNodePairingRequestsQueryDto,
  NodeCommandSurfaceResponseDto,
  NodePairingApproveResponseDto,
  NodePairingRequestViewDto,
  NodePairingSubmitResponseDto,
  RejectNodePairingDto,
  toNodePairingRequestView,
} from "./dto/node-pairing.dto";
import { Node, NodeStatus } from "./entities/node.entity";
import { NodePairingRequest } from "./entities/node-pairing-request.entity";
import {
  assertValidCommandList,
  computeEffectiveCommands,
  diffDeclaredCommandSurface,
  normalizeCommandList,
  normalizePublicKeySha256,
  publicKeyDigestsEqual,
  resolvePlatformCommandAllowlist,
} from "./node-surface-policy.util";

/** 配对请求默认滑动过期时间：5 分钟。 */
export const NODE_PAIRING_TTL_MS = 5 * 60 * 1000;

/** 迁移 `1790000000426` 定义的同 owner + 同指纹 pending 部分唯一索引名。 */
export const NODE_PAIRING_PENDING_UNIQUE_INDEX =
  "uq_node_pairing_requests_pending_owner_fp";

/** 可选 DI token：测试或策略扩展可覆盖平台白名单。 */
export const NODE_PLATFORM_ALLOWLIST_TOKEN = Symbol(
  "NODE_PLATFORM_ALLOWLIST_TOKEN",
);

/** 可选 DI token：测试可注入确定性时钟。 */
export const NODE_PAIRING_CLOCK_TOKEN = Symbol("NODE_PAIRING_CLOCK_TOKEN");

const DECLARABLE_NODE_STATUSES: NodeStatus[] = ["online", "offline"];

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

/** 配对/命令面接口的认证操作人最小投影。 */
export interface NodeGovernanceActor {
  id: number;
  username?: string;
  role: UserRole | string;
}

function isAdminActor(actor: NodeGovernanceActor): boolean {
  return actor.role === UserRole.ADMIN;
}

function normalizeOptionalNote(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function hashProvisionedMachineToken(): string {
  const entropy = randomBytes(32).toString("hex");
  return createHash("sha256")
    .update(`pairing-provisioned:${entropy}`, "utf8")
    .digest("hex");
}

/**
 * 个人节点两阶段配对审批与命令面零漂移治理服务。
 *
 * ## 阶段一：设备配对（`node_pairing_requests`）
 *  - 滑动 5 分钟 TTL：同一 `(owner_user_id, device_fingerprint)` 且公钥摘要一致的重连
 *    刷新现有 `pending` 行的 `expires_at` 与元数据，避免笔记本休眠重连刷出大量重复行；
 *  - 公钥防篡改取代：若同一设备再次申报配对但 `public_key_sha256` 发生变化，事务内
 *    先将旧 `pending` 标记为 `superseded`，再签发新的 `pending` 请求并落审计；
 *  - 审批通过时原子创建/关联 `"node"` 行并固化初始 `declared / approved / pending` 命令面。
 *
 * ## 阶段二：命令面零漂移（`node.*_commands_json`）
 *  - 桌面端升级申报新命令时，`approved_commands_json` 原样保留不中断，仅把新增差集
 *    `declared \ approved` 暂存到 `pending_commands_json`；
 *  - 生效命令始终由 `computeEffectiveCommands(declared, approved, platformAllowlist)`
 *    计算严格三方交集（fail-closed）。
 *
 * 写面一律遵循 ADR-026：使用 `insert` + 条件 `update`，不使用整行 `save()`。
 */
@Injectable()
export class NodePairingService {
  private readonly logger = new Logger(NodePairingService.name);

  constructor(
    @InjectRepository(NodePairingRequest)
    private readonly pairingRepo: Repository<NodePairingRequest>,
    @InjectRepository(Node)
    private readonly nodeRepo: Repository<Node>,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    @Inject(NODE_PLATFORM_ALLOWLIST_TOKEN)
    private readonly platformAllowlistOverride: readonly string[] | null = null,
    @Optional()
    @Inject(NODE_PAIRING_CLOCK_TOKEN)
    private readonly clock: (() => Date) | null = null,
  ) {}

  private now(): Date {
    return this.clock ? this.clock() : new Date();
  }

  private getPlatformAllowlist(): string[] {
    return resolvePlatformCommandAllowlist(this.platformAllowlistOverride);
  }

  private async runTransaction<T>(
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    if (this.pairingRepo.manager?.transaction) {
      return this.pairingRepo.manager.transaction(work);
    }
    throw new AppError(ErrorCode.INTERNAL_ERROR);
  }

  /**
   * 列表查询配对请求：
   *  - 查询前先将已过期的 `pending` 申请收敛为 `expired`；
   *  - 普通用户强制只看 `ownerUserId = actor.id`；ADMIN 可查看全部或按 `ownerUserId` 筛选。
   */
  async listPairingRequests(
    actor: NodeGovernanceActor,
    query: ListNodePairingRequestsQueryDto = {},
  ): Promise<NodePairingRequestViewDto[]> {
    const now = this.now();
    const admin = isAdminActor(actor);

    await this.expirePendingRequests(now, admin ? undefined : actor.id);

    const where: FindOptionsWhere<NodePairingRequest> = {};
    if (!admin) {
      where.ownerUserId = actor.id;
    } else if (query.ownerUserId !== undefined) {
      where.ownerUserId = query.ownerUserId;
    }

    const statusFilter = query.status ?? "pending";
    if (statusFilter !== "all") {
      where.status = statusFilter;
    }

    const fp = query.deviceFingerprint?.trim();
    if (fp) {
      where.deviceFingerprint = fp;
    }

    const limit = Math.min(
      Math.max(query.limit ?? DEFAULT_LIST_LIMIT, 1),
      MAX_LIST_LIMIT,
    );

    const rows = await this.pairingRepo.find({
      where,
      order: { createdAt: "DESC" },
      take: limit,
    });
    return rows.map(toNodePairingRequestView);
  }

  /**
   * 提交或滑动续期设备配对请求（5 分钟滑动 TTL；公钥变化取代前序 pending）。
   */
  async submitPairingRequest(
    actor: NodeGovernanceActor,
    dto: CreateNodePairingRequestDto,
  ): Promise<NodePairingSubmitResponseDto> {
    const deviceFingerprint = dto.deviceFingerprint.trim();
    if (!deviceFingerprint) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "deviceFingerprint must not be blank",
      });
    }
    const deviceName = dto.deviceName.trim();
    if (!deviceName) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "deviceName must not be blank",
      });
    }
    const platform = dto.platform.trim().toLowerCase();
    if (!platform) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "platform must not be blank",
      });
    }
    const publicKeySha256 = normalizePublicKeySha256(dto.publicKeySha256);
    const requestedCommands = assertValidCommandList(
      dto.requestedCommands ?? [],
      "requestedCommands",
    );

    return this.upsertPendingPairing(
      actor,
      {
        deviceFingerprint,
        deviceName,
        platform,
        publicKeySha256,
        requestedCommands,
      },
      true,
    );
  }

  private async upsertPendingPairing(
    actor: NodeGovernanceActor,
    input: {
      deviceFingerprint: string;
      deviceName: string;
      platform: string;
      publicKeySha256: string | null;
      requestedCommands: string[];
    },
    allowRetryOnRace: boolean,
  ): Promise<NodePairingSubmitResponseDto> {
    const now = this.now();
    const expiresAt = new Date(now.getTime() + NODE_PAIRING_TTL_MS);

    try {
      const outcome = await this.runTransaction(async (manager) => {
        const repo = manager.getRepository(NodePairingRequest);

        // 先将同 owner + 同指纹的已过期 pending 收敛为 expired，避免阻塞部分唯一索引。
        await repo.update(
          {
            ownerUserId: actor.id,
            deviceFingerprint: input.deviceFingerprint,
            status: "pending",
            expiresAt: LessThanOrEqual(now),
          },
          {
            status: "expired",
          },
        );

        const existing = await repo.findOne({
          where: {
            ownerUserId: actor.id,
            deviceFingerprint: input.deviceFingerprint,
            status: "pending",
          },
        });

        if (existing) {
          // 恒定时间比对公钥摘要：一致则滑动刷新 5 分钟 TTL，不刷重复行。
          if (
            publicKeyDigestsEqual(
              existing.publicKeySha256,
              input.publicKeySha256,
            )
          ) {
            const refreshed = await repo.update(
              { id: existing.id, status: "pending" },
              {
                deviceName: input.deviceName,
                platform: input.platform,
                requestedCommandsJson: input.requestedCommands,
                expiresAt,
              },
            );
            if (!refreshed.affected) {
              throw new AppError(ErrorCode.VALIDATION_FAILED, {
                detail:
                  "concurrent state change while refreshing pairing request",
              });
            }
            const reloaded = await repo.findOne({ where: { id: existing.id } });
            return {
              row: reloaded!,
              action: "refreshed" as const,
              supersededRequestId: null as string | null,
            };
          }

          // 公钥摘要变化：先将旧 pending 标记 superseded，再签发新 pending。
          const superseded = await repo.update(
            { id: existing.id, status: "pending" },
            {
              status: "superseded",
              reviewedAt: now,
              reviewNote:
                "Superseded by a newer pairing request with a different public key digest",
            },
          );
          if (!superseded.affected) {
            throw new AppError(ErrorCode.VALIDATION_FAILED, {
              detail:
                "concurrent state change while superseding pairing request",
            });
          }

          const newId = randomUUID();
          await repo.insert({
            id: newId,
            ownerUserId: actor.id,
            deviceFingerprint: input.deviceFingerprint,
            deviceName: input.deviceName,
            platform: input.platform,
            publicKeySha256: input.publicKeySha256,
            requestedCommandsJson: input.requestedCommands,
            status: "pending",
            expiresAt,
            reviewedByUserId: null,
            reviewedAt: null,
            reviewNote: null,
            nodeId: null,
            createdAt: now,
            updatedAt: now,
          });
          const created = await repo.findOne({ where: { id: newId } });
          return {
            row: created!,
            action: "superseded_and_created" as const,
            supersededRequestId: existing.id,
          };
        }

        const newId = randomUUID();
        await repo.insert({
          id: newId,
          ownerUserId: actor.id,
          deviceFingerprint: input.deviceFingerprint,
          deviceName: input.deviceName,
          platform: input.platform,
          publicKeySha256: input.publicKeySha256,
          requestedCommandsJson: input.requestedCommands,
          status: "pending",
          expiresAt,
          reviewedByUserId: null,
          reviewedAt: null,
          reviewNote: null,
          nodeId: null,
          createdAt: now,
          updatedAt: now,
        });
        const created = await repo.findOne({ where: { id: newId } });
        return {
          row: created!,
          action: "created" as const,
          supersededRequestId: null as string | null,
        };
      });

      if (outcome.action === "superseded_and_created") {
        await this.writeAudit(
          "node.pairing.superseded",
          "node-pairing",
          outcome.row.id,
          {
            requestId: outcome.row.id,
            supersededRequestId: outcome.supersededRequestId,
            deviceFingerprint: input.deviceFingerprint,
            publicKeyChanged: true,
            requestedCommands: input.requestedCommands,
          },
          actor,
        );
      } else if (outcome.action === "created") {
        await this.writeAudit(
          "node.pairing.requested",
          "node-pairing",
          outcome.row.id,
          {
            requestId: outcome.row.id,
            deviceFingerprint: input.deviceFingerprint,
            platform: input.platform,
            requestedCommands: input.requestedCommands,
            expiresAt: expiresAt.toISOString(),
          },
          actor,
        );
      }

      return {
        request: toNodePairingRequestView(outcome.row),
        action: outcome.action,
        supersededRequestId: outcome.supersededRequestId,
      };
    } catch (err: unknown) {
      if (
        allowRetryOnRace &&
        isUniqueViolation(err) &&
        uniqueConstraintName(err) === NODE_PAIRING_PENDING_UNIQUE_INDEX
      ) {
        return this.upsertPendingPairing(actor, input, false);
      }
      throw err;
    }
  }

  /**
   * 审批通过配对申请（仅属主本人或 ADMIN）：
   *  - 校验未过期且处于 `pending` 状态；
   *  - 支持审批初始放行命令子集（未放行的请求命令自动保留在 `pending_commands_json`）；
   *  - 同事务创建或更新关联 `"node"` 行并落审计日志。
   */
  async approvePairingRequest(
    requestId: string,
    actor: NodeGovernanceActor,
    dto: ApproveNodePairingDto = {},
  ): Promise<NodePairingApproveResponseDto> {
    const now = this.now();
    const admin = isAdminActor(actor);
    const reviewNote = normalizeOptionalNote(dto.reviewNote);

    const existing = await this.pairingRepo.findOne({
      where: { id: requestId },
    });
    if (!existing || (!admin && existing.ownerUserId !== actor.id)) {
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, { requestId });
    }

    if (
      existing.status === "pending" &&
      existing.expiresAt.getTime() <= now.getTime()
    ) {
      await this.pairingRepo.update(
        { id: requestId, status: "pending" },
        { status: "expired" },
      );
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `pairing request ${requestId} has expired`,
      });
    }

    if (existing.status !== "pending") {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `pairing request ${requestId} cannot be approved from status '${existing.status}'`,
      });
    }

    const requestedCommands = normalizeCommandList(
      existing.requestedCommandsJson,
    );
    const requestedSet = new Set(requestedCommands);

    let approvedCommands: string[];
    if (dto.approvedCommands !== undefined) {
      const candidate = assertValidCommandList(
        dto.approvedCommands,
        "approvedCommands",
      );
      const outside = candidate.filter((cmd) => !requestedSet.has(cmd));
      if (outside.length > 0) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `approvedCommands contains undeclared commands: ${outside.join(", ")}`,
        });
      }
      approvedCommands = candidate;
    } else {
      approvedCommands = [...requestedCommands];
    }

    const approvedSet = new Set(approvedCommands);
    const pendingCommands = requestedCommands.filter(
      (cmd) => !approvedSet.has(cmd),
    );

    const { updatedRequest, nodeId } = await this.runTransaction(
      async (manager) => {
        const pairingRepo = manager.getRepository(NodePairingRequest);
        const nodeRepo = manager.getRepository(Node);

        // 先检查是否已有同指纹节点（fail-closed：不得抢占他人设备或复用 revoked 节点）。
        const existingNode = await nodeRepo.findOne({
          where: { deviceFingerprint: existing.deviceFingerprint },
        });

        let targetNodeId: string;
        if (existingNode) {
          if (existingNode.ownerUserId !== existing.ownerUserId) {
            throw new AppError(ErrorCode.RESOURCE_EXISTS, {
              deviceFingerprint: existing.deviceFingerprint,
            });
          }
          if (existingNode.status === "revoked") {
            throw new AppError(ErrorCode.VALIDATION_FAILED, {
              detail: `node ${existingNode.id} is revoked and cannot be re-paired`,
            });
          }
          const nodeUpdate = await nodeRepo.update(
            {
              id: existingNode.id,
              ownerUserId: existing.ownerUserId,
              status: Not("revoked"),
            },
            {
              declaredCommandsJson: requestedCommands,
              approvedCommandsJson: approvedCommands,
              pendingCommandsJson: pendingCommands,
              surfaceReviewedAt: now,
            },
          );
          if (!nodeUpdate.affected) {
            throw new AppError(ErrorCode.VALIDATION_FAILED, {
              detail: `node ${existingNode.id} changed state concurrently during pairing approval`,
            });
          }
          targetNodeId = existingNode.id;
        } else {
          targetNodeId = randomUUID();
          await nodeRepo.insert({
            id: targetNodeId,
            deviceFingerprint: existing.deviceFingerprint,
            machineTokenHash: hashProvisionedMachineToken(),
            ownerUserId: existing.ownerUserId,
            executorId: null,
            capabilityProfile: "personal",
            assetOwnership: "personal",
            status: "offline",
            resourceLimits: {},
            clientVersion: null,
            lastHeartbeatAt: null,
            declaredCommandsJson: requestedCommands,
            approvedCommandsJson: approvedCommands,
            pendingCommandsJson: pendingCommands,
            surfaceReviewedAt: now,
            createdAt: now,
            updatedAt: now,
          });
        }

        // 条件写防并发双批或临界过期：仅当仍为 pending 且未过期时置 approved。
        const claim = await pairingRepo.update(
          {
            id: requestId,
            status: "pending",
            expiresAt: MoreThan(now),
          },
          {
            status: "approved",
            reviewedByUserId: actor.id,
            reviewedAt: now,
            reviewNote,
            nodeId: targetNodeId,
          },
        );
        if (!claim.affected) {
          throw new AppError(ErrorCode.VALIDATION_FAILED, {
            detail: `pairing request ${requestId} is no longer pending or has expired`,
          });
        }

        const reloaded = await pairingRepo.findOne({
          where: { id: requestId },
        });
        return { updatedRequest: reloaded!, nodeId: targetNodeId };
      },
    );

    const platformAllowlist = this.getPlatformAllowlist();
    const effectiveCommands = computeEffectiveCommands(
      requestedCommands,
      approvedCommands,
      platformAllowlist,
    );

    await this.writeAudit(
      "node.pairing.approve",
      "node-pairing",
      requestId,
      {
        requestId,
        nodeId,
        ownerUserId: existing.ownerUserId,
        reviewedByUserId: actor.id,
        deviceFingerprint: existing.deviceFingerprint,
        declaredCommands: requestedCommands,
        approvedCommands,
        pendingCommands,
        effectiveCommands,
        reviewNote,
      },
      actor,
    );

    return {
      request: toNodePairingRequestView(updatedRequest),
      nodeId,
      declaredCommands: requestedCommands,
      approvedCommands,
      pendingCommands,
      effectiveCommands,
    };
  }

  /**
   * 拒绝配对申请（仅属主本人或 ADMIN），条件写状态机并落审计日志。
   */
  async rejectPairingRequest(
    requestId: string,
    actor: NodeGovernanceActor,
    dto: RejectNodePairingDto = {},
  ): Promise<NodePairingRequestViewDto> {
    const now = this.now();
    const admin = isAdminActor(actor);
    const reviewNote = normalizeOptionalNote(dto.reviewNote);

    const existing = await this.pairingRepo.findOne({
      where: { id: requestId },
    });
    if (!existing || (!admin && existing.ownerUserId !== actor.id)) {
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, { requestId });
    }

    if (
      existing.status === "pending" &&
      existing.expiresAt.getTime() <= now.getTime()
    ) {
      await this.pairingRepo.update(
        { id: requestId, status: "pending" },
        { status: "expired" },
      );
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `pairing request ${requestId} has expired`,
      });
    }

    const result = await this.pairingRepo.update(
      {
        id: requestId,
        status: "pending",
        expiresAt: MoreThan(now),
      },
      {
        status: "rejected",
        reviewedByUserId: actor.id,
        reviewedAt: now,
        reviewNote,
      },
    );
    if (!result.affected) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `pairing request ${requestId} cannot be rejected from status '${existing.status}'`,
      });
    }

    const updated = await this.pairingRepo.findOne({
      where: { id: requestId },
    });

    await this.writeAudit(
      "node.pairing.reject",
      "node-pairing",
      requestId,
      {
        requestId,
        ownerUserId: existing.ownerUserId,
        reviewedByUserId: actor.id,
        deviceFingerprint: existing.deviceFingerprint,
        reviewNote,
      },
      actor,
    );

    return toNodePairingRequestView(updated!);
  }

  /**
   * 查询节点当前命令面与严格三方交集生效命令（属主本人或 ADMIN）。
   */
  async getCommandSurface(
    nodeId: string,
    actor: NodeGovernanceActor,
  ): Promise<NodeCommandSurfaceResponseDto> {
    const node = await this.requireAuthorizedNode(nodeId, actor);
    return this.buildSurfaceResponse(node);
  }

  /**
   * 桌面端升级后申报完整命令面（属主本人或 ADMIN）：
   *  - 已批准的 `approved_commands_json` 原封不动保留（不中断正在使用的命令）；
   *  - 仅将 `nextDeclared \ prevApproved` 写入 `pending_commands_json` 挂起待审；
   *  - 返回严格三方交集 `effectiveCommands = declared ∩ approved ∩ platformAllowlist`。
   */
  async declareCommandSurface(
    nodeId: string,
    actor: NodeGovernanceActor,
    dto: DeclareNodeSurfaceDto,
  ): Promise<NodeCommandSurfaceResponseDto> {
    const node = await this.requireAuthorizedNode(nodeId, actor);
    if (!DECLARABLE_NODE_STATUSES.includes(node.status)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `node ${nodeId} cannot declare command surface from status '${node.status}'`,
      });
    }

    const nextDeclared = assertValidCommandList(
      dto.declaredCommands,
      "declaredCommands",
    );
    const diff = diffDeclaredCommandSurface(
      node.approvedCommandsJson,
      nextDeclared,
    );

    const where: FindOptionsWhere<Node> = {
      id: nodeId,
      status: In(DECLARABLE_NODE_STATUSES),
      ...(isAdminActor(actor) ? {} : { ownerUserId: actor.id }),
    };

    const result = await this.nodeRepo.update(where, {
      declaredCommandsJson: diff.declared,
      pendingCommandsJson: diff.newlyPending,
    });
    if (!result.affected) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `node ${nodeId} state changed concurrently while declaring command surface`,
      });
    }

    const updated = await this.requireAuthorizedNode(nodeId, actor);
    const response = this.buildSurfaceResponse(updated);

    await this.writeAudit(
      "node.surface.declare",
      "node-surface",
      nodeId,
      {
        nodeId,
        actorUserId: actor.id,
        declaredCommands: response.declaredCommands,
        approvedCommands: response.approvedCommands,
        pendingCommands: response.pendingCommands,
        effectiveCommands: response.effectiveCommands,
        hasPendingDrift: response.hasPendingDrift,
      },
      actor,
    );

    return response;
  }

  /**
   * 审批待决命令子集（并支持明确拒绝 pending 子集或即时回收已批命令），
   * 更新 `approved_commands_json` / `pending_commands_json` / `surface_reviewed_at` 并落审计。
   */
  async approveCommandSurface(
    nodeId: string,
    actor: NodeGovernanceActor,
    dto: ApproveNodeSurfaceDto = {},
  ): Promise<NodeCommandSurfaceResponseDto> {
    const node = await this.requireAuthorizedNode(nodeId, actor);
    if (node.status === "revoked") {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `node ${nodeId} is revoked and its command surface cannot be updated`,
      });
    }

    const prevApproved = normalizeCommandList(node.approvedCommandsJson);
    const prevPending = normalizeCommandList(node.pendingCommandsJson);
    const prevApprovedSet = new Set(prevApproved);
    const prevPendingSet = new Set(prevPending);

    const explicitApprove =
      dto.approveCommands !== undefined
        ? assertValidCommandList(dto.approveCommands, "approveCommands")
        : undefined;
    const rejectList =
      dto.rejectCommands !== undefined
        ? assertValidCommandList(dto.rejectCommands, "rejectCommands")
        : [];
    const revokeList =
      dto.revokeCommands !== undefined
        ? assertValidCommandList(dto.revokeCommands, "revokeCommands")
        : [];
    const reviewNote = normalizeOptionalNote(dto.reviewNote);

    const approveAllEffective =
      dto.approveAll === true ||
      (explicitApprove === undefined &&
        rejectList.length === 0 &&
        revokeList.length === 0);

    const toApprove = approveAllEffective
      ? [...prevPending]
      : (explicitApprove ?? []);

    const rejectSet = new Set(rejectList);
    const revokeSet = new Set(revokeList);
    const overlap = toApprove.filter(
      (cmd) => rejectSet.has(cmd) || revokeSet.has(cmd),
    );
    if (overlap.length > 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `conflicting command decisions for: ${overlap.join(", ")}`,
      });
    }

    // 只能放行当前 pending（或幂等重放已批准）的命令，不允许凭空批准节点未声明的能力。
    const invalidApprove = toApprove.filter(
      (cmd) => !prevPendingSet.has(cmd) && !prevApprovedSet.has(cmd),
    );
    if (invalidApprove.length > 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `cannot approve commands not in pending surface: ${invalidApprove.join(", ")}`,
      });
    }

    const nextApprovedSet = new Set(prevApproved);
    for (const cmd of toApprove) {
      nextApprovedSet.add(cmd);
    }
    for (const cmd of revokeList) {
      nextApprovedSet.delete(cmd);
    }
    const nextApproved = [...nextApprovedSet].sort();

    const resolvedPendingSet = new Set([...toApprove, ...rejectList]);
    const nextPending = prevPending
      .filter((cmd) => !resolvedPendingSet.has(cmd))
      .sort();

    const now = this.now();
    const where: FindOptionsWhere<Node> = {
      id: nodeId,
      status: Not("revoked"),
      ...(isAdminActor(actor) ? {} : { ownerUserId: actor.id }),
    };

    const result = await this.nodeRepo.update(where, {
      approvedCommandsJson: nextApproved,
      pendingCommandsJson: nextPending,
      surfaceReviewedAt: now,
    });
    if (!result.affected) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `node ${nodeId} state changed concurrently while approving command surface`,
      });
    }

    const updated = await this.requireAuthorizedNode(nodeId, actor);
    const response = this.buildSurfaceResponse(updated);

    await this.writeAudit(
      "node.surface.approve",
      "node-surface",
      nodeId,
      {
        nodeId,
        actorUserId: actor.id,
        approvedAdded: toApprove,
        rejectedCommands: rejectList,
        revokedCommands: revokeList,
        declaredCommands: response.declaredCommands,
        approvedCommands: response.approvedCommands,
        pendingCommands: response.pendingCommands,
        effectiveCommands: response.effectiveCommands,
        reviewNote,
      },
      actor,
    );

    return response;
  }

  private async expirePendingRequests(
    now: Date,
    ownerUserId?: number,
  ): Promise<void> {
    const where: FindOptionsWhere<NodePairingRequest> = {
      status: "pending",
      expiresAt: LessThanOrEqual(now),
      ...(ownerUserId !== undefined ? { ownerUserId } : {}),
    };
    await this.pairingRepo.update(where, { status: "expired" });
  }

  private async requireAuthorizedNode(
    nodeId: string,
    actor: NodeGovernanceActor,
  ): Promise<Node> {
    const where: FindOptionsWhere<Node> = isAdminActor(actor)
      ? { id: nodeId }
      : { id: nodeId, ownerUserId: actor.id };
    const node = await this.nodeRepo.findOne({ where });
    if (!node) {
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, { nodeId });
    }
    return node;
  }

  private buildSurfaceResponse(node: Node): NodeCommandSurfaceResponseDto {
    const declaredCommands = normalizeCommandList(node.declaredCommandsJson);
    const approvedCommands = normalizeCommandList(node.approvedCommandsJson);
    const pendingCommands = normalizeCommandList(node.pendingCommandsJson);
    const platformAllowlist = this.getPlatformAllowlist();
    const effectiveCommands = computeEffectiveCommands(
      declaredCommands,
      approvedCommands,
      platformAllowlist,
    );
    return {
      nodeId: node.id,
      deviceFingerprint: node.deviceFingerprint,
      declaredCommands,
      approvedCommands,
      pendingCommands,
      effectiveCommands,
      platformAllowlist,
      hasPendingDrift: pendingCommands.length > 0,
      surfaceReviewedAt: node.surfaceReviewedAt ?? null,
    };
  }

  /** 审计旁路：失败只 warn，绝不回滚已提交的治理决策。 */
  private async writeAudit(
    action: string,
    resource: string,
    resourceId: string,
    detail: Record<string, unknown>,
    actor: NodeGovernanceActor,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor.id,
        username: actor.username,
        action,
        resource,
        resourceId,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `node governance audit write failed (${action}, id=${resourceId}): ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
