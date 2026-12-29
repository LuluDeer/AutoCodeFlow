/**
 * 交付回流对委派服务的惰性端口（ModuleRef 解析用，零业务 import，避免文件级循环依赖）。
 * EmployeeDelegationService.complete 经此端口触发自动回推；EmployeeDeliveryService 实现它。
 */
export const EMPLOYEE_DELIVERY_AUTO_REPLY_PORT = Symbol(
  "EMPLOYEE_DELIVERY_AUTO_REPLY_PORT",
);

export interface EmployeeDeliveryAutoReplyPort {
  autoReplyForDelegation(delegationId: string): Promise<void>;
}
