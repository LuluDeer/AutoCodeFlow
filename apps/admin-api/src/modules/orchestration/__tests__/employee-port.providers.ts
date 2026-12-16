import { EmployeeBudgetService } from "../../employee/budget/employee-budget.service";
import { EmployeeLeaseService } from "../../employee/lease/employee-lease.service";
import {
  ORCH_BUDGET_PORT,
  ORCH_LEASE_PORT,
} from "../dispatch/employee-lease-budget.port";

/** 独立 Nest 测试模块沿用 OrchestrationModule 的端口绑定，复用同一个真实服务实例。 */
export const ORCH_LEASE_PROVIDERS = [
  EmployeeLeaseService,
  { provide: ORCH_LEASE_PORT, useExisting: EmployeeLeaseService },
];

export const ORCH_EMPLOYEE_PROVIDERS = [
  ...ORCH_LEASE_PROVIDERS,
  EmployeeBudgetService,
  { provide: ORCH_BUDGET_PORT, useExisting: EmployeeBudgetService },
];
