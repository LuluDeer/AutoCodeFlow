import { ApiProperty } from "@nestjs/swagger";

/**
 * 员工归档停机盘点（`GET /api/employees/:id/offboarding-checklist` 的只读出参）。
 *
 * 只读**不写库**：给运营在真的归档之前看清「这个人还挂着多少东西」。
 * 五个数字的口径都写死在 `EmployeeOffboardingService.checklist` 里，
 * 与 `onArchive` 的三步副作用一一对应（少一个数字就意味着有一类残留没被停机覆盖）：
 *
 * | 字段 | 口径 |
 * |---|---|
 * | `openWorkItems` | `work_item.state` 非终态（`done` / `cancelled` 之外） |
 * | `openDelegations` | `employee_delegations.status` ∈ pending / accepted，**双向**计入（该员工是委派方或接收方） |
 * | `pendingDecisions` | `employee_decision.status = 'proposed'`（未裁决） |
 * | `enabledCharters` | `employee_duty_charters.enabled = true` |
 * | `activeLeases` | 该员工名下编排节点运行持有、且 `expires_at > now` 的 `resource_lease` 行 |
 */
export class OffboardingChecklistDto {
  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty({
    description: "员工当前生命周期状态（draft / published / archived）",
  })
  status: string;

  @ApiProperty({ description: "在办工作项数（state 非终态 done / cancelled）" })
  openWorkItems: number;

  @ApiProperty({
    description: "未收尾委派数（pending / accepted，委派方与接收方双向计入）",
  })
  openDelegations: number;

  @ApiProperty({
    description: "未决请示数（employee_decision.status = proposed）",
  })
  pendingDecisions: number;

  @ApiProperty({
    description: "启用中的值守章程数（employee_duty_charters.enabled）",
  })
  enabledCharters: number;

  @ApiProperty({
    description:
      "有效租约数（该员工编排节点运行持有且未过期的 resource_lease 行；会话面租约无员工归属，不计入）",
  })
  activeLeases: number;
}
