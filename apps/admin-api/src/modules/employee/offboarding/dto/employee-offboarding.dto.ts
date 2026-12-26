import { ApiProperty } from "@nestjs/swagger";

/**
 * 员工归档停机盘点（`GET /api/employees/:id/offboarding-checklist` 的只读出参）。
 *
 * 只读**不写库**：给运营在真的归档之前看清「这个人还挂着多少东西」。
 * 每个数字的口径都写死在 `EmployeeOffboardingService.checklist` 里，
 * 与 `onArchive` 的六步副作用一一对应（少一个数字就意味着有一类残留没被停机覆盖）：
 *
 * | 字段 | 口径 | onArchive 的对应步骤 |
 * |---|---|---|
 * | `openWorkItems` | `work_item.state` 非终态（`done` / `cancelled` 之外） | ④ 迁 `blocked`（不改派） |
 * | `openDelegations` | `employee_delegations.status` ∈ pending / accepted，**双向**计入（该员工是委派方或接收方） | ③ 取消 |
 * | `pendingDecisions` | `employee_decision.status = 'proposed'`（未裁决） | ② 转人工 |
 * | `enabledCharters` | `employee_duty_charters.enabled = true` | ① 停用 |
 * | `liveLeases` | 该员工名下编排节点运行持有、且 `expires_at > now` 的 `resource_lease` 行 | ⑤ 置过期 |
 * | `activeGrants` | `employee_grant.status = 'active'` | ⑥ 撤销 |
 * | `activeLeases` | 与 `liveLeases` 同源同值（同一条 SQL），保留给既有「五个数字」读面 | ⑤（同一步） |
 * | `quotaLayers` | `employee_quota_layer` 里 `scope = 'employee'` 且 `scope_id` 命中该员工的行 | **没有对应步骤**：停机不删配额层，只报数提示人工清理 |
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
      "生效中的授权数（employee_grant.status = active）；归档会把这些行改成 revoked",
  })
  activeGrants: number;

  @ApiProperty({
    description:
      "仍有效的租约数（该员工编排节点运行持有且 expires_at > now 的 resource_lease 行；会话面租约无员工归属，不计入）；归档会把这些行置过期",
  })
  liveLeases: number;

  @ApiProperty({
    description:
      "挂在该员工名下的配额层行数（employee_quota_layer 里 scope = employee 且 scope_id = 该员工）；归档**不删**配额层，这一项只用于提醒人工清理",
  })
  quotaLayers: number;

  @ApiProperty({
    description:
      "与 liveLeases 同源同值（既有五个数字里的旧字段名，保留兼容；新读面请用 liveLeases）",
  })
  activeLeases: number;
}
