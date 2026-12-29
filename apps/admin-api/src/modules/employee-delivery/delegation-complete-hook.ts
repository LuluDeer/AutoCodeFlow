import type { Logger } from "@nestjs/common";
import type { ModuleRef } from "@nestjs/core";

import {
  EMPLOYEE_DELIVERY_AUTO_REPLY_PORT,
  type EmployeeDeliveryAutoReplyPort,
} from "./employee-delivery.port";

/**
 * Wave 63：委派 complete() 收尾后的交付回推钩子。
 *
 * fail-open：ModuleRef 惰性解析（strict:false）——模块未装配 / 服务缺席 / 回推失败
 * 一律只 warn，不影响 complete 的返回结果；不引入静态模块依赖（避免与
 * employee-delivery → group-chat → employee-delegation 的依赖链成环）。
 */
export async function notifyDelegationCompleted(
  moduleRef: ModuleRef | undefined | null,
  delegationId: string,
  logger: Pick<Logger, "warn">,
): Promise<void> {
  if (!moduleRef) return;
  try {
    const port = moduleRef.get<EmployeeDeliveryAutoReplyPort>(
      EMPLOYEE_DELIVERY_AUTO_REPLY_PORT,
      { strict: false },
    );
    if (!port || typeof port.autoReplyForDelegation !== "function") return;
    await port.autoReplyForDelegation(delegationId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(
      `employee delivery auto-reply skipped (fail-open) id=${delegationId}: ${message.slice(0, 200)}`,
    );
  }
}
