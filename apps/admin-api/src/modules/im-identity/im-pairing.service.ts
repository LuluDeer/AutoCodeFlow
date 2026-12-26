import { randomInt } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import {
  DataSource,
  type EntityManager,
  type FindOptionsWhere,
  MoreThan,
  Repository,
} from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { AuditService } from "../audit/audit.service";
import { isProjectRole } from "../project/entities/project-member.entity";
import { UsersService } from "../users/users.service";
import {
  IM_PAIRING_LIST_DEFAULT_LIMIT,
  IM_PAIRING_LIST_MAX_LIMIT,
  type ApproveImPairingDto,
  type ApproveImPairingResponseDto,
  type DenyImPairingDto,
  type ImPairingListResponseDto,
  type IssueImPairingResponseDto,
  type ListImPairingsQueryDto,
} from "./dto/im-pairing.dto";
import {
  IM_PAIRING_PLATFORMS,
  ImPairingRequest,
  type ImPairingPlatform,
} from "./entities/im-pairing-request.entity";
import type { ImIdentity } from "./entities/im-identity.entity";
import { ImIdentityService } from "./im-identity.service";

/** 无歧义配对码字符集（移除 0/O/1/I，共 32 字符，8 位 ≈ 40 bit 密码学熵）。 */
export const PAIRING_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const PAIRING_CODE_SEGMENT_LEN = 4;
/** 配对码默认有效期：10 分钟。 */
export const PAIRING_TTL_MS = 10 * 60 * 1000;
/** 配对码唯一冲突最大重试次数。 */
export const PAIRING_CODE_MAX_RETRIES = 8;
/** 外部发送方 ID 长度上限（对齐 `im_identities.imSenderId` varchar(128)）。 */
export const PAIRING_MAX_SENDER_ID_LEN = 128;

export const IM_PAIRING_APPROVE_ACTION = "im_pairing.approve";
export const IM_PAIRING_DENY_ACTION = "im_pairing.deny";

const PAIRING_CODE_PATTERN = new RegExp(
  `^[${PAIRING_CODE_ALPHABET}]{${PAIRING_CODE_SEGMENT_LEN}}-[${PAIRING_CODE_ALPHABET}]{${PAIRING_CODE_SEGMENT_LEN}}$`,
);
const PAIRING_CODE_COMPACT_PATTERN = new RegExp(
  `^[${PAIRING_CODE_ALPHABET}]{${PAIRING_CODE_SEGMENT_LEN * 2}}$`,
);

/**
 * 使用密码学安全 `crypto.randomInt` 生成 `XXXX-XXXX` 一次性配对码。
 */
export function generatePairingCode(): string {
  let seg1 = "";
  let seg2 = "";
  for (let i = 0; i < PAIRING_CODE_SEGMENT_LEN; i += 1) {
    seg1 += PAIRING_CODE_ALPHABET[randomInt(0, PAIRING_CODE_ALPHABET.length)];
    seg2 += PAIRING_CODE_ALPHABET[randomInt(0, PAIRING_CODE_ALPHABET.length)];
  }
  return `${seg1}-${seg2}`;
}

/**
 * 规范化并校验配对码：自动去空白、转大写，兼容有无连字符输入（`XXXXXXXX` → `XXXX-XXXX`）。
 */
export function normalizePairingCode(raw: string): string {
  const cleaned = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  const formatted = PAIRING_CODE_COMPACT_PATTERN.test(cleaned)
    ? `${cleaned.slice(0, PAIRING_CODE_SEGMENT_LEN)}-${cleaned.slice(PAIRING_CODE_SEGMENT_LEN)}`
    : cleaned;
  if (!PAIRING_CODE_PATTERN.test(formatted)) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "配对码格式非法（应为 XXXX-XXXX 无歧义大写字母数字组合）",
    });
  }
  return formatted;
}

/**
 * 构造零 LLM 成本发送给未绑定 IM 发送方的自助配对提示文案。
 */
export function buildPairingReplyText(
  code: string,
  ttlSeconds: number,
): string {
  const minutes = Math.max(1, Math.ceil(ttlSeconds / 60));
  return `您的 IM 身份尚未绑定平台账号，本次自服务配对码为：${code}（约 ${minutes} 分钟内有效）。请将该配对码发给管理员审批完成绑定。`;
}

function assertValidPairingPlatform(platform: string): ImPairingPlatform {
  if (!(IM_PAIRING_PLATFORMS as readonly string[]).includes(platform)) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `不支持的 IM 配对平台：${String(platform)}`,
    });
  }
  return platform as ImPairingPlatform;
}

function normalizeOptionalText(
  raw: string | null | undefined,
  maxLen: number,
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { code?: unknown; driverError?: { code?: unknown } };
  return rec.code === "23505" || rec.driverError?.code === "23505";
}

type ApproveTxResult =
  | { outcome: "expired" }
  | { outcome: "approved"; pairing: ImPairingRequest; binding: ImIdentity };

type DenyTxResult =
  { outcome: "expired" } | { outcome: "denied"; pairing: ImPairingRequest };

/**
 * 自服务 IM 通道发送方配对码服务。
 *
 * 零信任入网闭环：
 *  1. `issueOrReusePairingCode`：未绑定员工触发时签发 10 分钟一次性配对码（同发送方
 *     存在未过期 `pending` 记录时幂等复用防刷），零 LLM 消耗；
 *  2. `listPairings`：管理员按状态/平台查看配对列表，并顺带自动收敛过期 `pending`；
 *  3. `approvePairing`：事务加行锁校验未过期 `pending` → 原子写入 `im_identities`
 *     与 `im_pairing_requests.status = 'approved'` → 审计落证；
 *  4. `denyPairing`：拒绝配对请求并记录备注与审计。
 */
@Injectable()
export class ImPairingService {
  private readonly logger = new Logger(ImPairingService.name);

  constructor(
    @InjectRepository(ImPairingRequest)
    private readonly pairingRepo: Repository<ImPairingRequest>,
    private readonly imIdentity: ImIdentityService,
    private readonly users: UsersService,
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * 签发或幂等复用 10 分钟一次性配对码。
   * 同 `(platform, externalSenderId)` 若已有未过期的 `pending` 记录，直接复用原码防刷。
   */
  async issueOrReusePairingCode(
    platform: string,
    externalSenderId: string,
    senderDisplay?: string | null,
    channelId?: string | null,
  ): Promise<IssueImPairingResponseDto> {
    const validPlatform = assertValidPairingPlatform(platform);
    const trimmedSenderId =
      typeof externalSenderId === "string" ? externalSenderId.trim() : "";
    if (
      !trimmedSenderId ||
      trimmedSenderId.length > PAIRING_MAX_SENDER_ID_LEN
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `externalSenderId 长度必须在 1-${PAIRING_MAX_SENDER_ID_LEN} 字符之间`,
      });
    }

    const display = normalizeOptionalText(senderDisplay, 255);
    const channel = normalizeOptionalText(channelId, 255);
    const now = new Date();

    // 顺带将同一发送方已过期的 pending 标记为 expired，避免脏状态残留。
    await this.markExpiredPending(now, {
      platform: validPlatform,
      externalSenderId: trimmedSenderId,
    });

    const existing = await this.pairingRepo.findOne({
      where: {
        platform: validPlatform,
        externalSenderId: trimmedSenderId,
        status: "pending",
        expiresAt: MoreThan(now),
      },
      order: { createdAt: "DESC" },
    });

    if (existing) {
      let needsSave = false;
      if (display && existing.senderDisplay !== display) {
        existing.senderDisplay = display;
        needsSave = true;
      }
      if (channel && existing.channelId !== channel) {
        existing.channelId = channel;
        needsSave = true;
      }
      const persisted = needsSave
        ? await this.pairingRepo.save(existing)
        : existing;
      const ttlSeconds = Math.max(
        1,
        Math.ceil((persisted.expiresAt.getTime() - now.getTime()) / 1000),
      );
      return {
        pairing: persisted,
        reused: true,
        ttlSeconds,
        replyText: buildPairingReplyText(persisted.code, ttlSeconds),
      };
    }

    const expiresAt = new Date(now.getTime() + PAIRING_TTL_MS);
    for (let attempt = 0; attempt < PAIRING_CODE_MAX_RETRIES; attempt += 1) {
      const code = generatePairingCode();
      const row = this.pairingRepo.create({
        code,
        platform: validPlatform,
        externalSenderId: trimmedSenderId,
        senderDisplay: display,
        channelId: channel,
        status: "pending",
        expiresAt,
        targetUserId: null,
        reviewedByUserId: null,
        reviewedAt: null,
        reviewNote: null,
      });
      try {
        const saved = await this.pairingRepo.save(row);
        const ttlSeconds = Math.ceil(PAIRING_TTL_MS / 1000);
        return {
          pairing: saved,
          reused: false,
          ttlSeconds,
          replyText: buildPairingReplyText(saved.code, ttlSeconds),
        };
      } catch (err: unknown) {
        if (
          isPgUniqueViolation(err) &&
          attempt < PAIRING_CODE_MAX_RETRIES - 1
        ) {
          continue;
        }
        throw err;
      }
    }

    throw new AppError(ErrorCode.INTERNAL_ERROR);
  }

  /**
   * 管理员查询配对请求列表，自动收敛已过期的 `pending` 记录。
   */
  async listPairings(
    query: ListImPairingsQueryDto = {},
  ): Promise<ImPairingListResponseDto> {
    const now = new Date();
    const expiredMarked = await this.markExpiredPending(now);

    const where: FindOptionsWhere<ImPairingRequest> = {};
    if (query.status && query.status !== "all") {
      where.status = query.status;
    }
    if (query.platform) {
      where.platform = assertValidPairingPlatform(query.platform);
    }

    const rawLimit = query.limit ?? IM_PAIRING_LIST_DEFAULT_LIMIT;
    const limit = Math.min(
      IM_PAIRING_LIST_MAX_LIMIT,
      Math.max(1, Math.trunc(rawLimit)),
    );

    const [items, total] = await this.pairingRepo.findAndCount({
      where,
      order: { createdAt: "DESC" },
      take: limit,
    });

    return { items, total, expiredMarked };
  }

  /**
   * 管理员审批通过配对码：校验 pending 且未过期 → 事务原子绑定 `im_identities`
   * 并标记 `approved` → 写审计日志。
   */
  async approvePairing(
    rawCode: string,
    dto: ApproveImPairingDto,
    actor?: { id: number; username: string },
  ): Promise<ApproveImPairingResponseDto> {
    const code = normalizePairingCode(rawCode);
    if (!Number.isInteger(dto.targetUserId) || dto.targetUserId < 1) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "targetUserId 必须为正整数",
      });
    }
    if (dto.projectRole !== undefined && !isProjectRole(dto.projectRole)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `非法 projectRole：${String(dto.projectRole)}`,
      });
    }

    const user = await this.users.findByIdOrNull(dto.targetUserId);
    if (!user) {
      throw new AppError(ErrorCode.USER_ID_NOT_FOUND, {
        id: dto.targetUserId,
      });
    }
    if (user.isActive === false) {
      throw new AppError(ErrorCode.ACCOUNT_DISABLED);
    }

    const now = new Date();
    const projectId = normalizeOptionalText(dto.projectId, 128);
    const reviewNote = normalizeOptionalText(dto.note, 500);

    const executeApprove = async (
      manager?: EntityManager,
    ): Promise<ApproveTxResult> => {
      const pairing = await this.findByCodeForUpdate(code, manager);
      if (!pairing) {
        throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
          resource: "im_pairing",
          code,
        });
      }
      if (pairing.status !== "pending") {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `配对码当前状态为 ${pairing.status}，无法重复审批`,
        });
      }

      const repo = manager
        ? manager.getRepository(ImPairingRequest)
        : this.pairingRepo;

      if (pairing.expiresAt.getTime() <= now.getTime()) {
        pairing.status = "expired";
        await repo.save(pairing);
        // 正常返回使事务提交 expired 状态，事务外再抛出错误告知调用方。
        return { outcome: "expired" };
      }

      const binding = await this.imIdentity.upsertBindingFromPairing(
        {
          platform: pairing.platform,
          imSenderId: pairing.externalSenderId,
          platformUserId: user.id,
          projectId,
          projectRole: dto.projectRole ?? null,
          actor,
        },
        manager,
      );

      pairing.status = "approved";
      pairing.targetUserId = user.id;
      pairing.reviewedByUserId = actor?.id ?? null;
      pairing.reviewedAt = now;
      pairing.reviewNote = reviewNote;
      const savedPairing = await repo.save(pairing);

      return { outcome: "approved", pairing: savedPairing, binding };
    };

    const result = this.dataSource
      ? await this.dataSource.transaction((manager) => executeApprove(manager))
      : await executeApprove();

    if (result.outcome === "expired") {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "配对码已过期，请让发送方重新获取配对码",
      });
    }

    await this.writeApproveAudit(actor, result.pairing, result.binding);
    return { pairing: result.pairing, binding: result.binding };
  }

  /**
   * 管理员拒绝配对码并记录可选备注与审计日志。
   */
  async denyPairing(
    rawCode: string,
    dto: DenyImPairingDto = {},
    actor?: { id: number; username: string },
  ): Promise<ImPairingRequest> {
    const code = normalizePairingCode(rawCode);
    const now = new Date();
    const reviewNote = normalizeOptionalText(dto?.note, 500);

    const executeDeny = async (
      manager?: EntityManager,
    ): Promise<DenyTxResult> => {
      const pairing = await this.findByCodeForUpdate(code, manager);
      if (!pairing) {
        throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
          resource: "im_pairing",
          code,
        });
      }
      if (pairing.status !== "pending") {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `配对码当前状态为 ${pairing.status}，无法拒绝`,
        });
      }

      const repo = manager
        ? manager.getRepository(ImPairingRequest)
        : this.pairingRepo;

      if (pairing.expiresAt.getTime() <= now.getTime()) {
        pairing.status = "expired";
        await repo.save(pairing);
        return { outcome: "expired" };
      }

      pairing.status = "denied";
      pairing.reviewedByUserId = actor?.id ?? null;
      pairing.reviewedAt = now;
      pairing.reviewNote = reviewNote;
      const saved = await repo.save(pairing);
      return { outcome: "denied", pairing: saved };
    };

    const result = this.dataSource
      ? await this.dataSource.transaction((manager) => executeDeny(manager))
      : await executeDeny();

    if (result.outcome === "expired") {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "配对码已过期",
      });
    }

    await this.writeDenyAudit(actor, result.pairing);
    return result.pairing;
  }

  /**
   * 批量收敛所有已过期的 `pending` 配对记录为 `expired`。
   */
  async markExpiredPending(
    now: Date = new Date(),
    scope?: { platform: ImPairingPlatform; externalSenderId: string },
  ): Promise<number> {
    if (typeof this.pairingRepo.createQueryBuilder !== "function") {
      return 0;
    }
    const qb = this.pairingRepo
      .createQueryBuilder()
      .update(ImPairingRequest)
      .set({ status: "expired", updatedAt: now })
      .where("status = :pendingStatus", { pendingStatus: "pending" })
      .andWhere("expires_at <= :now", { now });

    if (scope) {
      qb.andWhere("platform = :platform", {
        platform: scope.platform,
      }).andWhere("external_sender_id = :senderId", {
        senderId: scope.externalSenderId,
      });
    }

    const res = await qb.execute();
    return res.affected ?? 0;
  }

  private async findByCodeForUpdate(
    code: string,
    manager?: EntityManager,
  ): Promise<ImPairingRequest | null> {
    const repo = manager
      ? manager.getRepository(ImPairingRequest)
      : this.pairingRepo;
    if (manager && typeof repo.createQueryBuilder === "function") {
      return repo
        .createQueryBuilder("p")
        .setLock("pessimistic_write")
        .where("p.code = :code", { code })
        .getOne();
    }
    return repo.findOne({ where: { code } });
  }

  private async writeApproveAudit(
    actor: { id: number; username: string } | undefined,
    pairing: ImPairingRequest,
    binding: ImIdentity,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor?.id,
        username: actor?.username,
        action: "im_pairing.approve",
        resource: "im_pairing",
        resourceId: pairing.id,
        detail: {
          code: pairing.code,
          platform: pairing.platform,
          externalSenderId: pairing.externalSenderId,
          targetUserId: pairing.targetUserId,
          bindingId: binding.id,
          projectId: binding.projectId,
          projectRole: binding.projectRole,
          reviewNote: pairing.reviewNote,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${IM_PAIRING_APPROVE_ACTION}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  private async writeDenyAudit(
    actor: { id: number; username: string } | undefined,
    pairing: ImPairingRequest,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor?.id,
        username: actor?.username,
        action: "im_pairing.deny",
        resource: "im_pairing",
        resourceId: pairing.id,
        detail: {
          code: pairing.code,
          platform: pairing.platform,
          externalSenderId: pairing.externalSenderId,
          reviewNote: pairing.reviewNote,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${IM_PAIRING_DENY_ACTION}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
