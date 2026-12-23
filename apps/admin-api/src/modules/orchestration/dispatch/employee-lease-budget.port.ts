import type { EntityManager } from "typeorm";

/**
 * 编排 → employee 域的租约 / 预算端口（ARCH-01）。
 *
 * 背景：编排状态机曾直接注入 employee 域的租约服务 / 预算服务类，两个 employee
 * 子模块又是 `@Global()`，导致这条「互斥原语 + 钱的写路径」依赖在模块图上不可见、
 * 也没有契约层。本端口只暴露编排**实际调用到**的方法：
 *
 * - 租约：`acquire` / `renew` / `release`（fencing 校验辅助方法不进端口）；
 * - 预算：`reserve` / `settle` / `release`（分配查询 / 列表等读面不进端口）。
 *
 * 实现由 `OrchestrationModule` 用 `useExisting` 指向 employee 域既有 service；
 * 被调方零改动，行为零变化。编排侧只依赖本文件的接口，不 import employee 服务类。
 */

/** 租约模式（与 employee 域 `ResourceLeaseMode` 同形，端口不回引其类型）。 */
export type OrchLeaseMode = "shared" | "exclusive";

/** fencing token 入参（与 employee 域 `FencingTokenInput` 同形）。 */
export type OrchFencingToken = string | number | bigint;

/** 编排从租约句柄上只读的字段视图。 */
export interface OrchLeaseHandle {
  id: string;
  fencingToken: number;
}

export const ORCH_LEASE_PORT = Symbol("ORCH_LEASE_PORT");

export interface OrchLeasePort {
  /** 获取或续租资源独占租约；冲突 / 过期接管语义由实现侧保证。 */
  acquire(
    resourceKey: string,
    holderRunId: string,
    ttlSeconds?: number,
    mode?: OrchLeaseMode,
  ): Promise<OrchLeaseHandle>;

  /** 按 leaseId + token 续租；token 不匹配 / 已过期 ⇒ 409 FENCED。 */
  renew(
    leaseId: string,
    fencingToken: OrchFencingToken,
    ttlSeconds?: number,
  ): Promise<OrchLeaseHandle>;

  /** 释放租约；token 不匹配 ⇒ 409 FENCED；行已不存在 ⇒ 幂等成功。 */
  release(leaseId: string, fencingToken: OrchFencingToken): Promise<void>;
}

export const ORCH_BUDGET_PORT = Symbol("ORCH_BUDGET_PORT");

export interface OrchBudgetPort {
  /** 沿 parent 链逐层扣 reserved；可复用调用方事务。 */
  reserve(
    allocationId: string,
    amountRu: unknown,
    manager?: EntityManager,
  ): Promise<unknown>;

  /** reserved → settled（只动本层）；可复用调用方事务。 */
  settle(
    allocationId: string,
    amountRu: unknown,
    manager?: EntityManager,
  ): Promise<unknown>;

  /** 释放本层未用 reserved；可复用调用方事务（fork 切片同源认领用）。 */
  release(
    allocationId: string,
    amountRu: unknown,
    manager?: EntityManager,
  ): Promise<unknown>;
}
