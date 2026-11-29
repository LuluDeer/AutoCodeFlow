import { Injectable, NotFoundException } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import {
  ExecutorUserBinding,
  type ExecutorBindingSource,
} from "./entities/executor-user-binding.entity";

/**
 * ownership guard 与「资源不存在」共用的统一文案。
 *
 * 非属主与设备不存在都走同一条 NotFoundException 分支，响应不泄漏资源存在性
 * （对齐 workbench assertOwner / executor.controller.assertExecutorWriteAccess）。
 */
export const EXECUTOR_NOT_FOUND_MESSAGE = "Executor not found";

/** PG 唯一约束冲突码；用于并发 bind 的回读兜底。 */
const PG_UNIQUE_VIOLATION = "23505";

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === PG_UNIQUE_VIOLATION
  );
}

/**
 * Round3 D1：设备-用户关联的数据服务。只负责绑定行本身，不碰 register 身份链，
 * 也不知道 HTTP 身份主体——isAdmin 由调用方（D2 guard / controller）传入。
 */
@Injectable()
export class ExecutorBindingService {
  constructor(
    @InjectRepository(ExecutorUserBinding)
    private readonly repo: Repository<ExecutorUserBinding>,
  ) {}

  /**
   * 幂等 upsert：同一 (executorId,userId) 只有一行。
   * - 不存在 → 新建，createdAt 由 DB/实体生成；
   * - 已存在 → 只更新 source，id 与 createdAt 均保持不变；
   * - 并发双写 → 输家撞 23505 后回读胜者再更新 source，不把冲突冒泡成 500。
   */
  async bind(
    executorId: string,
    userId: number,
    source: ExecutorBindingSource,
  ): Promise<ExecutorUserBinding> {
    const existing = await this.repo.findOne({
      where: { executorId, userId },
    });
    if (existing) {
      if (existing.source === source) return existing;
      existing.source = source;
      // adr-026-exempt: 绑定表无状态列，唯一写字段 source 是关联来源标记；
      // UNIQUE(executorId,userId) 兜并发，重复绑定只会幂等收敛到同一值。
      return await this.repo.save(existing);
    }

    const row = this.repo.create({ executorId, userId, source });
    try {
      // adr-026-exempt: 新行插入（非状态写）；UNIQUE 约束保证并发只有一行胜出。
      return await this.repo.save(row);
    } catch (err: unknown) {
      if (!isUniqueViolation(err)) throw err;
      const winner = await this.repo.findOne({
        where: { executorId, userId },
      });
      if (!winner) throw err;
      if (winner.source === source) return winner;
      winner.source = source;
      // adr-026-exempt: 23505 冲突后回读胜者，只改非状态列 source；唯一键已保证单行。
      return await this.repo.save(winner);
    }
  }

  /**
   * 解绑（退出登录不解绑；供管理员/解绑端点使用）。
   * @returns true 表示确实删掉了一行，false 表示本来就没有绑定。
   */
  async unbind(executorId: string, userId: number): Promise<boolean> {
    const result = await this.repo.delete({ executorId, userId });
    return (result.affected ?? 0) > 0;
  }

  /** ownership guard 的只读判定；参数顺序固定为 (userId, executorId)。 */
  async isBound(userId: number, executorId: string): Promise<boolean> {
    const count = await this.repo.count({ where: { userId, executorId } });
    return count > 0;
  }

  /**
   * 返回**绑定行**（不是 executorId 字符串数组）：source / createdAt 要随行给到
   * 上层（设备面板要显示 source，申请审批据它分支）；调用方需要 id 时
   * `.map((b) => b.executorId)` 即可。
   */
  async listUserExecutors(userId: number): Promise<ExecutorUserBinding[]> {
    return await this.repo.find({
      where: { userId },
      order: { createdAt: "ASC" },
    });
  }

  /**
   * Round6 应用读面过滤用的只读投影：当前用户绑定设备的 executorId 数组。
   * 刻意复用 listUserExecutors 作为唯一真值源（不复制 where/排序条件），
   * 上层只拿到 id，不接触 source/createdAt 等绑定行细节。
   * 空数组 = 一台设备都没绑定；调用方据此 fail-closed。
   */
  async listBoundExecutorIds(userId: number): Promise<string[]> {
    const rows = await this.listUserExecutors(userId);
    return rows.map((b) => b.executorId);
  }

  /** 同上，按 executorId 反查（管理员设备详情 / 绑定申请去重）。 */
  async listExecutorUsers(executorId: string): Promise<ExecutorUserBinding[]> {
    return await this.repo.find({
      where: { executorId },
      order: { createdAt: "ASC" },
    });
  }

  /**
   * 用户能否管理该设备上的应用。
   * isAdmin=true 直接放行（零查询）；否则只看绑定，非属主与未绑定同形 404。
   */
  async assertUserCanManage(
    userId: number,
    executorId: string,
    isAdmin: boolean,
  ): Promise<void> {
    if (isAdmin) return;
    if (!(await this.isBound(userId, executorId))) {
      throw new NotFoundException(EXECUTOR_NOT_FOUND_MESSAGE);
    }
  }
}
