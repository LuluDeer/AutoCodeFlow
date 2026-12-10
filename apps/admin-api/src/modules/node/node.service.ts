import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { createHash, randomUUID } from "node:crypto";
import { In, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  isUniqueViolation,
  uniqueConstraintName,
} from "../../common/utils/pg-unique-violation.util";
import { RegisterPersonalNodeDto } from "./dto/node.dto";
import { Node, NodeStatus } from "./entities/node.entity";

/** 迁移 `1790000000211` 的唯一索引名（撞 23505 时按约束名精确分流）。 */
export const NODE_FINGERPRINT_UNIQUE_INDEX = "uq_node_fingerprint";

/** 重新注册 / 心跳可命中的状态：offline 是心跳超时标记，online 是在线。 */
const RE_REGISTERABLE_STATUSES: NodeStatus[] = ["online", "offline"];
/** 可被管理员置 orphaned 的状态（已 orphaned 幂等重放按非法转换处理）。 */
const ORPHANABLE_STATUSES: NodeStatus[] = ["online", "offline"];
/** 可被管理员吊销的状态（revoked 不可恢复，重复吊销按非法转换处理）。 */
const REVOCABLE_STATUSES: NodeStatus[] = ["online", "offline", "orphaned"];

/**
 * 设备明文令牌 → 持久化摘要。
 *
 * 只存 sha256 十六进制小写，永不存明文；接口层不接受客户端传入的 hash
 * （DTO 无 `machineTokenHash` 字段，全局 `forbidNonWhitelisted` 会 400），
 * 因此「客户端自带 hash 冒充服务端计算」在装配层就不存在入口。
 */
export function hashMachineToken(machineToken: string): string {
  return createHash("sha256").update(machineToken, "utf8").digest("hex");
}

/**
 * Phase 1 切片 4a：`node` 设备 / 工位节点注册与状态机。
 *
 * ## 注册幂等（D-15 / ADR-047 §2.2）
 *
 * `uq_node_fingerprint` 是**全局**唯一索引：同一台设备（稳定硬件 ID）无论重装
 * 多少次都只应有一行。`registerPersonal` 的语义：
 *   1. 指纹命中且 `owner_user_id == userId` → **复用该行**并置 `status='online'`、
 *      刷新 `last_heartbeat_at`/`updated_at`，同时把 `machine_token_hash` 轮换为新
 *      明文 token 的摘要（设备重装后本地 token 会变，旧摘要必须失效）；
 *   2. 指纹命中但归属他人 → `RESOURCE_EXISTS`(409) **fail-closed**，绝不抢设备；
 *   3. 未命中 → INSERT（服务端生成 uuid）；并发重复注册撞 23505 时按同一指纹
 *      重新读取，归属相同则走 1 的复用路径（幂等），归属不同则走 2 的拒绝路径。
 *
 * `revoked` 不可恢复：同 owner 再注册会命中 0 行，按 `VALIDATION_FAILED`（400）
 * 解释「需管理员审批」；`orphaned` 同样只能由管理员回收后重新绑定。
 *
 * ## 状态写全部条件化（ADR-026）
 *
 * 每个会写 `status` 的 SQL 都把**当前状态**放进 WHERE：
 *   · heartbeat: `id AND owner_user_id = userId AND status IN ('online','offline')`
 *   · markOffline: `id AND status = 'online'`
 *   · markOrphaned: `id AND status IN ('online','offline')`
 *   · revoke: `id AND status IN ('online','offline','orphaned')`
 * 0 行 ≠ 静默成功：读回当前行给出可解释错误（不存在 → `RELATED_RESOURCE_NOT_FOUND`，
 * 存在但状态不允许 → `VALIDATION_FAILED`）。heartbeat 的 0 行**统一**
 * `RELATED_RESOURCE_NOT_FOUND`，不区分「不存在」与「别人的节点」——不泄露归属。
 *
 * ## 为什么不用整行 `save()`
 *
 * `save()` 会把读快照里的其余列一起回写：并发的管理员 orphan/revoke、另一次
 * 心跳刷新的 `last_heartbeat_at` 都可能被旧快照盖回去。故全部走列级
 * `repository.update()` + 条件 WHERE。
 */
@Injectable()
export class NodeService {
  constructor(
    @InjectRepository(Node)
    private readonly repo: Repository<Node>,
  ) {}

  /**
   * personal 节点注册（`POST /api/nodes/register`，当前 JWT 用户）。
   *
   * 返回库里的当前行（不是内存构造对象），调用方经 `toNodeDto` 输出时不会带出
   * `machine_token_hash`。
   */
  async registerPersonal(
    userId: number,
    dto: RegisterPersonalNodeDto,
  ): Promise<Node> {
    const deviceFingerprint = dto.deviceFingerprint.trim();
    if (!deviceFingerprint) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "deviceFingerprint must not be blank",
      });
    }
    const machineTokenHash = hashMachineToken(dto.machineToken);

    // 先读后写（常见的重复注册路径）；并发窗口由 23505 兜底。
    const existing = await this.repo.findOne({
      where: { deviceFingerprint },
    });
    if (existing) {
      return this.reuseOrReject(
        existing,
        userId,
        machineTokenHash,
        dto.clientVersion,
      );
    }

    const id = randomUUID();
    const now = new Date();
    try {
      await this.repo.insert({
        id,
        deviceFingerprint,
        machineTokenHash,
        ownerUserId: userId,
        // personal 注册不接受客户端指定 profile / assetOwnership：固定为
        // personal + personal（升级到 shared 是管理员动作，不在本接口）。
        capabilityProfile: "personal",
        assetOwnership: "personal",
        status: "online",
        resourceLimits: {},
        clientVersion: dto.clientVersion ?? null,
        lastHeartbeatAt: now,
        createdAt: now,
        updatedAt: now,
      });
    } catch (err: unknown) {
      // 并发重复注册：同一指纹的 INSERT 只有一个赢家；输家按约束名精确识别后
      // 重新读取（绝不把别的唯一冲突误报成设备已存在）。
      if (
        isUniqueViolation(err) &&
        uniqueConstraintName(err) === NODE_FINGERPRINT_UNIQUE_INDEX
      ) {
        const raced = await this.repo.findOne({
          where: { deviceFingerprint },
        });
        if (raced) {
          return this.reuseOrReject(
            raced,
            userId,
            machineTokenHash,
            dto.clientVersion,
          );
        }
      }
      throw err;
    }

    return this.requireNode(id);
  }

  /**
   * 心跳：仅 owner、仅 online/offline 可续命。
   *
   * 0 行统一 `RELATED_RESOURCE_NOT_FOUND`（422）——不区分「节点不存在」「属于别人」
   * 「已 orphaned/revoked」，避免跨用户枚举节点归属。
   */
  async heartbeat(
    nodeId: string,
    userId: number,
    clientVersion?: string,
  ): Promise<Node> {
    const result = await this.repo.update(
      {
        id: nodeId,
        ownerUserId: userId,
        status: In(RE_REGISTERABLE_STATUSES),
      },
      {
        status: "online",
        lastHeartbeatAt: new Date(),
        // 未上报版本 = 保留数据库旧值，不把已知版本盖成 NULL。
        ...(clientVersion !== undefined ? { clientVersion } : {}),
      },
    );
    if (!result.affected) {
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, { nodeId });
    }
    return this.requireNode(nodeId);
  }

  /**
   * 心跳超时 / 主动下线：`online → offline` 条件写，**不改归属**（D-13/ADR-047
   * §3.3：offline 只是心跳超时标记）。由定时扫描或心跳超时判定内部调用；本轮
   * 只提供 service 方法，不开放 HTTP 面。
   */
  async markOffline(nodeId: string): Promise<Node> {
    const result = await this.repo.update(
      { id: nodeId, status: "online" },
      { status: "offline" },
    );
    if (!result.affected) {
      await this.throwTransitionFailure(nodeId, "mark offline", ["online"]);
    }
    return this.requireNode(nodeId);
  }

  /** ADMIN：`online/offline → orphaned`（停派新任务；在途按 ADR-043 策略）。 */
  async markOrphaned(nodeId: string): Promise<Node> {
    const result = await this.repo.update(
      { id: nodeId, status: In(ORPHANABLE_STATUSES) },
      { status: "orphaned" },
    );
    if (!result.affected) {
      await this.throwTransitionFailure(nodeId, "mark orphaned", [
        "online",
        "offline",
      ]);
    }
    return this.requireNode(nodeId);
  }

  /** ADMIN：`online/offline/orphaned → revoked`；revoked 不可恢复。 */
  async revoke(nodeId: string): Promise<Node> {
    const result = await this.repo.update(
      { id: nodeId, status: In(REVOCABLE_STATUSES) },
      { status: "revoked" },
    );
    if (!result.affected) {
      await this.throwTransitionFailure(nodeId, "revoke", [
        "online",
        "offline",
        "orphaned",
      ]);
    }
    return this.requireNode(nodeId);
  }

  /** 当前用户的节点（含历史状态，便于客户端展示「已吊销/待回收」）。 */
  async listMine(userId: number): Promise<Node[]> {
    return this.repo.find({
      where: { ownerUserId: userId },
      order: { createdAt: "DESC" },
    });
  }

  /** ADMIN：全部节点（新建在前）。 */
  async listAll(): Promise<Node[]> {
    return this.repo.find({ order: { createdAt: "DESC" } });
  }

  // ── 内部：同 owner 复用 / 跨 owner 拒绝 ────────────────────────────────

  private async reuseOrReject(
    existing: Node,
    userId: number,
    machineTokenHash: string,
    clientVersion?: string,
  ): Promise<Node> {
    // 设备已在他人名下：fail-closed，不抢设备、不轮换 token。
    if (existing.ownerUserId !== userId) {
      throw new AppError(ErrorCode.RESOURCE_EXISTS, {
        deviceFingerprint: existing.deviceFingerprint,
      });
    }
    // personal 注册不接受 shared 下行：profile 变更只能由管理员动作承担。
    if (existing.capabilityProfile !== "personal") {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail:
          `node ${existing.id} is registered as '${existing.capabilityProfile}'; ` +
          "personal registration cannot change capability profile",
      });
    }

    const result = await this.repo.update(
      {
        id: existing.id,
        ownerUserId: userId,
        status: In(RE_REGISTERABLE_STATUSES),
      },
      {
        status: "online",
        machineTokenHash,
        lastHeartbeatAt: new Date(),
        ...(clientVersion !== undefined ? { clientVersion } : {}),
      },
    );
    if (!result.affected) {
      // 预读之后行状态被并发推进（典型：管理员刚 revoke / orphan）。
      // 重新读回真实状态，绝不按旧快照覆盖。
      await this.throwTransitionFailure(existing.id, "re-register", [
        "online",
        "offline",
      ]);
    }
    return this.requireNode(existing.id);
  }

  /**
   * 条件写 0 行时的可解释错误：先读回当前行，不存在 → 422，存在 → 400。
   *
   * 返回类型 `Promise<never>`：调用点不需要 `return`，也让 TS 知道其后代码不可达。
   */
  private async throwTransitionFailure(
    nodeId: string,
    action: string,
    allowed: NodeStatus[],
  ): Promise<never> {
    const current = await this.repo.findOne({ where: { id: nodeId } });
    if (!current) {
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, { nodeId });
    }
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail:
        `node ${nodeId} cannot ${action} from status '${current.status}' ` +
        `(allowed: ${allowed.join(", ")})`,
    });
  }

  private async requireNode(nodeId: string): Promise<Node> {
    const node = await this.repo.findOne({ where: { id: nodeId } });
    if (!node) {
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, { nodeId });
    }
    return node;
  }
}
