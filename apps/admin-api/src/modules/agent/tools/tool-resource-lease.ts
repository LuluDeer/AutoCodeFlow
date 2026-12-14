import type { Logger } from "@nestjs/common";

import type { AppError } from "../../../common/errors/app-error";
import type { EmployeeLeaseService } from "../../employee/lease/employee-lease.service";
import type { EmployeeResourceLeaseResponseDto } from "../../employee/lease/dto/employee-lease.dto";
import { MAX_RESOURCE_KEY_LENGTH } from "../../employee/lease/lease.util";
import type { ToolInvokeContext } from "./agent-api.client";
import type { AgentToolSpec } from "./tool-registry";

/**
 * 工具层租约 TTL（任务书 §5：TTL 默认 120s）。
 *
 * 为什么是 120s：工具调用受 `TOOL_TIMEOUT_MS` 约束，120s 足够覆盖执行段；
 * 即使进程在执行中崩溃，租约也会在 2 分钟内自然过期，另一个会话可接管，
 * 不会留下永久锁。
 */
export const TOOL_RESOURCE_LEASE_TTL_SECONDS = 120;

/** 进程内幂等缓存上限（按 `${session.id}:${toolCallId}` 计）。 */
const MAX_COMPLETED_CALLS = 512;

/**
 * 工具层资源租约冲突（结构化失败）。
 *
 * 为什么不直接把 `AppError("RESOURCE_LEASE_CONFLICT")` 抛给 AgentApiClient：
 * 后者的错误通道只有 `errorMessage` 字符串，`AppError.params` 里的 holder
 * 会在这一层丢掉。本类把 `errorCode + resourceKey + holderRunId + expiresAt`
 * 一并写进 message，模型/台账/日志都能读到**当前持有者**，会话按普通工具
 * 失败收敛（`isError:true`），不会把整个 run 打崩。
 */
export class ToolResourceLeaseConflictError extends Error {
  readonly errorCode = "RESOURCE_LEASE_CONFLICT";
  readonly resourceKey: string;
  readonly holderRunId: string;
  readonly expiresAt: string;
  readonly params: Record<string, unknown>;

  constructor(resourceKey: string, holderRunId: string, expiresAt: string) {
    const params = {
      errorCode: "RESOURCE_LEASE_CONFLICT",
      resourceKey,
      holderRunId,
      expiresAt,
    };
    super(`RESOURCE_LEASE_CONFLICT: ${JSON.stringify(params)}`);
    this.name = "ToolResourceLeaseConflictError";
    this.resourceKey = resourceKey;
    this.holderRunId = holderRunId;
    this.expiresAt = expiresAt;
    this.params = params;
  }
}

/**
 * 纯函数：从工具声明解析资源键。
 *
 * - 未声明 / 返回非数组 / 元素非字符串 ⇒ 空数组（不参与租约）；
 * - trim + 去重 + 丢弃空键与超长键（>255，列宽上限）；
 * - 不排序：保留声明顺序，保证多键 acquire 的顺序确定（避免两个工具以
 *   不同顺序拿同一组锁时互相死等）。
 */
export function resolveResourceKeys(
  spec: AgentToolSpec,
  args: Record<string, unknown>,
): string[] {
  if (!spec.resourceKeys) return [];
  if (!args || typeof args !== "object") return [];
  const raw = spec.resourceKeys(args);
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const key = item.trim();
    if (!key || key.length > MAX_RESOURCE_KEY_LENGTH) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

/** 协调器依赖的最小租约面（便于单测用假实现，不拖真 PG）。 */
export type ToolLeasePort = Pick<
  EmployeeLeaseService,
  "acquire" | "release" | "assertFencingToken" | "runFencedWrite"
>;

/** P2-C：租约冲突旁路（生成聊天 ask）的输入。 */
export interface ToolLeaseConflictInput {
  sessionId?: string;
  resourceKey: string;
  holderRunId: string;
  expiresAt: string;
}

/**
 * P2-B · 工具执行前后的租约协调器。
 *
 * 顺序：解析 key → 幂等缓存命中则直接返回 → 逐个 acquire → 执行工具 →
 * finally 逆序 release。任何 acquire 冲突都**不执行工具**；已拿到的锁在
 * finally 里释放（不会因第二个 key 冲突把第一个 key 锁死）。
 *
 * 幂等：`ctx.idempotencyKey` 就是既有 `${session.id}:${call.id}`（
 * `ToolExecutorService.execute` 构造）。同一 key 已成功过 ⇒ 直接回缓存结果，
 * 不再次 acquire/执行。缓存是**进程内**的；跨进程重启的「同一 toolCallId」
 * 由既有 `agent_tool_calls` in_flight 台账兜底（本切片不新建表）。
 */
export class ToolResourceLeaseCoordinator {
  private readonly completed = new Map<string, unknown>();

  constructor(
    private readonly lease: ToolLeasePort | null,
    private readonly logger?: Pick<Logger, "warn">,
    private readonly onConflict?: (
      input: ToolLeaseConflictInput,
    ) => Promise<unknown>,
  ) {}

  async run<T>(input: {
    spec: AgentToolSpec;
    args: Record<string, unknown>;
    ctx?: ToolInvokeContext;
    execute: () => Promise<T>;
  }): Promise<T> {
    const keys = resolveResourceKeys(input.spec, input.args);
    if (keys.length === 0) return input.execute();

    const cacheKey = input.ctx?.idempotencyKey;
    if (cacheKey && this.completed.has(cacheKey)) {
      return this.completed.get(cacheKey) as T;
    }

    // 独立装配（既有单测 / 局部 bootstrap）没有挂 EmployeeLeaseModule：
    // 保持旧行为并留 warn。生产 AppModule 恒挂载该模块，此分支不会静默
    // 关闭 fencing；真装配缺失由 app 启动时的模块清单承担。
    if (!this.lease) {
      this.logger?.warn(
        `Tool ${input.spec.name}: EmployeeLeaseService 未装配，资源租约已跳过`,
      );
      return input.execute();
    }

    const holderRunId = input.ctx?.sessionId?.trim();
    if (!holderRunId) {
      throw new Error(
        `RESOURCE_LEASE_HOLDER_MISSING: 工具 ${input.spec.name} 缺少会话 id，拒绝无主租约`,
      );
    }

    const acquired: EmployeeResourceLeaseResponseDto[] = [];
    try {
      for (const key of keys) {
        try {
          acquired.push(
            await this.lease.acquire(
              key,
              holderRunId,
              TOOL_RESOURCE_LEASE_TTL_SECONDS,
            ),
          );
        } catch (err: unknown) {
          // 不能写 `err instanceof AppError`：AppError 构造时把原型挂到
          // Nest 内置异常类（BadRequestException / ConflictException…）上，
          // instanceof AppError 恒为 false。按稳定码字段识别。
          const appErr = err as Partial<AppError> | null;
          if (appErr?.errorCode === "RESOURCE_LEASE_CONFLICT") {
            const holderRunId = String(appErr.params?.holderRunId ?? "unknown");
            const expiresAt = String(appErr.params?.expiresAt ?? "");
            // P2-C：冲突旁路生成聊天 ask；失败只 warn，绝不改变工具失败语义。
            await this.notifyConflict(
              input.ctx?.sessionId,
              key,
              holderRunId,
              expiresAt,
            );
            throw new ToolResourceLeaseConflictError(
              key,
              holderRunId,
              expiresAt,
            );
          }
          throw err;
        }
      }

      // 执行前再校验一次 token（条件更新：key+token 未过期才命中）。业务写
      // 仍应把 token 带进自己的 WHERE；这一步保证「租约在工具真正执行时
      // 仍有效」，过期/被接管会在副作用前变成 409 FENCED。
      for (const handle of acquired) {
        await this.lease.assertFencingToken(
          handle.resourceKey,
          handle.fencingToken,
        );
      }

      // P2-B-2：把 token 交给 handler，让**写入侧**能把
      // `WHERE fencing_token = :token` 带进业务条件。模型不可控（ctx 由
      // executor 构造，handler 只读）。多键工具暂只暴露首个 token：它们的
      // 每个 key 有独立 token，单个字段无法表达，P3 再扩展为 map。
      if (input.ctx && acquired.length > 0) {
        input.ctx.fencingToken = String(acquired[0].fencingToken);
      }

      // 单资源键工具把「租约校验 + 业务执行」整体包进 runFencedWrite：
      // 它先拿同一 resource_key 的事务级 advisory lock，再校验 token，最后
      // 执行 handler。并发的 acquire/renew/release 也要拿同一把 advisory
      // lock ⇒ 接管必须等本次业务执行结束，不会出现「assert 通过后 token
      // 被换掉、旧 holder 仍写成功」的窗口。多键工具暂不包装（试点无此形态）。
      const result =
        keys.length === 1
          ? await this.lease.runFencedWrite(
              keys[0],
              acquired[0].fencingToken,
              () => input.execute(),
            )
          : await input.execute();
      if (cacheKey) this.remember(cacheKey, result);
      return result;
    } finally {
      // 逆序释放；释放失败（租约过期/已被接管）只 warn，不覆盖工具本身的
      // 结果——副作用已经发生，这里抛错只会让模型误以为工具没执行。
      for (const handle of [...acquired].reverse()) {
        try {
          await this.lease.release(handle.id, handle.fencingToken);
        } catch (err: unknown) {
          this.logger?.warn(
            `Tool ${input.spec.name}: 释放租约 ${handle.resourceKey} 失败 — ` +
              (err instanceof Error ? err.message : String(err)),
          );
        }
      }
    }
  }

  private async notifyConflict(
    sessionId: string | undefined,
    resourceKey: string,
    holderRunId: string,
    expiresAt: string,
  ): Promise<void> {
    if (!this.onConflict || !sessionId) return;
    try {
      await this.onConflict({
        sessionId,
        resourceKey,
        holderRunId,
        expiresAt,
      });
    } catch (err: unknown) {
      this.logger?.warn(
        `Tool lease conflict ask failed (${resourceKey}): ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  private remember(key: string, result: unknown): void {
    if (this.completed.size >= MAX_COMPLETED_CALLS) {
      const oldest = this.completed.keys().next().value;
      if (oldest !== undefined) this.completed.delete(oldest);
    }
    this.completed.set(key, result);
  }
}
