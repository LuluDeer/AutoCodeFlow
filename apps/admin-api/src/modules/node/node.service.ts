import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { createHash, randomUUID } from "node:crypto";
import { In, Not, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  isUniqueViolation,
  uniqueConstraintName,
} from "../../common/utils/pg-unique-violation.util";
import { AuditService } from "../audit/audit.service";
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
 *   · markOfflineForOwner（R361 HTTP 主动下线）:
 *     `id AND owner_user_id = userId AND status = 'online'`；0 行时读回**本人**行
 *     区分「offline（幂等直返、零写入）」/「不存在或他人（422）」/「orphaned|revoked（400）」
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
  private readonly logger = new Logger(NodeService.name);

  constructor(
    @InjectRepository(Node)
    private readonly repo: Repository<Node>,
    // C4-b：ADMIN 绑定/解绑 personal 节点的审计旁路。@Optional 让既有
    // `new NodeService(repo)` 单测装配保持可编译；生产由 @Global AuditModule 注入。
    @Optional()
    private readonly audit: AuditService | null = null,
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
   * §3.3：offline 只是心跳超时标记）。
   *
   * **服务端内部口径（无 owner 谓词）**：由定时扫描或心跳超时判定调用，不是 HTTP
   * 面。客户端主动下线（锁屏 / 退出登录 / 退出应用）走 `markOfflineForOwner`——
   * 那条带 owner 条件与 offline 幂等语义。两条刻意分开：本方法的重复调用是
   * 「状态机非法转换」（400），客户端重复下线必须幂等 200。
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

  /**
   * R361 契约 §2.1：客户端主动下线（`POST /api/nodes/:id/offline`，仅 owner）。
   *
   * 语义：
   *  - `online → offline`：条件写 `id AND owner_user_id = userId AND status = 'online'`，
   *    返回更新后行；**不改** `owner_user_id` / `machine_token_hash` /
   *    `capability_profile` / `last_heartbeat_at`（下线是心跳语义，不是治理动作，
   *    也不伪造心跳时间）；
   *  - `offline`：直接返回当前行（**零写入**、不写审计、不动 `last_heartbeat_at`），
   *    锁屏/退出与后台定时并发触发时重复调用是正常现象；
   *  - 节点不存在 / 不属于当前用户：统一 422 `RELATED_RESOURCE_NOT_FOUND`
   *    （与 heartbeat 同口径，不泄露归属）；
   *  - `orphaned` / `revoked`：400 `VALIDATION_FAILED`，detail 含当前状态
   *    （复用 `throwTransitionFailure` 文案口径；归属已由本人行确认，不泄露他人状态）。
   */
  async markOfflineForOwner(nodeId: string, userId: number): Promise<Node> {
    const result = await this.repo.update(
      { id: nodeId, ownerUserId: userId, status: "online" },
      { status: "offline" },
    );
    if (result.affected) {
      return this.requireNode(nodeId);
    }
    // 0 行：先读回**本人**行。owner 谓词同时承担「不泄露归属」与「幂等直返」。
    const current = await this.repo.findOne({
      where: { id: nodeId, ownerUserId: userId },
    });
    if (!current) {
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, { nodeId });
    }
    if (current.status === "offline") {
      return current;
    }
    // orphaned / revoked：本人节点但状态不允许下线。
    await this.throwTransitionFailure(nodeId, "mark offline", [
      "online",
      "offline",
    ]);
  }

  /**
   * C4-b：ADMIN 把 personal 节点绑定到一台执行器（`POST /nodes/:id/executor`）。
   *
   * 约束：
   *  - 节点必须存在且 `capability_profile='personal'`；
   *  - 执行器必须存在；
   *  - 同一 node 已有不同 executor → 409（要求先解绑）；事务内先锁 node 行，
   *    并发双绑同一 node 只允许一个赢家；
   *  - 同一 executor 至多绑定一个节点（锁 executor 行，冲突 409
   *    `RESOURCE_EXISTS`）。
   *
   * 审计 `node.executor.bind` best-effort：写失败只 warn，不回滚绑定。
   */
  async bindExecutor(
    nodeId: string,
    executorId: string,
    actor?: { id?: number } | null,
  ): Promise<Node> {
    const normalizedExecutorId = executorId.trim().toLowerCase();
    await this.repo.manager.transaction(async (manager) => {
      // C4-d：先锁 node 行，保证「同一 node 只能绑定一个 executor」在并发
      // 双绑下也只允许一个赢家（此前只锁 executor，两个不同 executor 可先后
      // 覆盖同一 node）。
      const lockedNodes = (await manager.query(
        `SELECT "id" FROM "node" WHERE "id" = $1 FOR UPDATE`,
        [nodeId],
      )) as { id: string }[];
      if (lockedNodes.length === 0) {
        throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, { nodeId });
      }
      const nodes = manager.getRepository(Node);
      const node = await nodes.findOne({ where: { id: nodeId } });
      if (!node) {
        throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, { nodeId });
      }
      if (node.capabilityProfile !== "personal") {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `node ${nodeId} is not personal`,
        });
      }
      if (
        node.executorId !== null &&
        node.executorId !== normalizedExecutorId
      ) {
        throw new AppError(ErrorCode.RESOURCE_EXISTS, {
          nodeId,
          executorId: node.executorId,
        });
      }
      const executors = (await manager.query(
        `SELECT "id" FROM "executors" WHERE "id" = $1 FOR UPDATE`,
        [normalizedExecutorId],
      )) as { id: string }[];
      if (executors.length === 0) {
        throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
          executorId: normalizedExecutorId,
        });
      }
      const other = await nodes.findOne({
        where: { executorId: normalizedExecutorId, id: Not(nodeId) },
      });
      if (other) {
        throw new AppError(ErrorCode.RESOURCE_EXISTS, {
          executorId: normalizedExecutorId,
          nodeId: other.id,
        });
      }
      await nodes.update(
        { id: nodeId, capabilityProfile: "personal" },
        { executorId: normalizedExecutorId },
      );
    });
    await this.writeNodeAudit("node.executor.bind", nodeId, {
      nodeId,
      executorId: normalizedExecutorId,
      adminUserId: actor?.id ?? null,
    });
    return this.requireNode(nodeId);
  }

  /**
   * C4-b：解绑（`DELETE /nodes/:id/executor`）。幂等：已解绑返回当前行。
   * 审计 `node.executor.unbind` 记录解绑前的 executorId（无绑定时为 null）。
   */
  async unbindExecutor(
    nodeId: string,
    actor?: { id?: number } | null,
  ): Promise<Node> {
    let previousExecutorId: string | null = null;
    await this.repo.manager.transaction(async (manager) => {
      const locked = (await manager.query(
        `SELECT "id" FROM "node" WHERE "id" = $1 FOR UPDATE`,
        [nodeId],
      )) as { id: string }[];
      if (locked.length === 0) {
        throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, { nodeId });
      }
      const nodes = manager.getRepository(Node);
      const node = await nodes.findOne({ where: { id: nodeId } });
      if (!node) {
        throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, { nodeId });
      }
      previousExecutorId = node.executorId;
      if (previousExecutorId !== null) {
        await nodes.update(
          { id: nodeId, executorId: previousExecutorId },
          { executorId: null },
        );
      }
    });
    await this.writeNodeAudit("node.executor.unbind", nodeId, {
      nodeId,
      executorId: previousExecutorId,
      adminUserId: actor?.id ?? null,
    });
    return this.requireNode(nodeId);
  }

  /** C4-b 审计旁路：失败只 warn，绝不回滚已提交的绑定/解绑。 */
  private async writeNodeAudit(
    action: string,
    nodeId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "node",
        resourceId: nodeId,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `node audit write failed (${action}, node=${nodeId}): ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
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
