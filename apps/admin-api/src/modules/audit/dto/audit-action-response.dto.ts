import { ApiProperty } from "@nestjs/swagger";

/**
 * `GET /audit-actions` 响应契约（R285-D）。
 *
 * 只暴露审计行里**已持久化的摘要字段**：`args_hash` 是 `sha256(stableKey(args))`
 * 的十六进制摘要（参数原值从未落库），响应里也不存在 `args` 键；`approvalId`
 * 属审批域内部桥接列，本轮不对外。
 */
export class AuditActionListItemDto {
  @ApiProperty({
    type: String,
    description:
      "bigserial 主键的十进制字符串（bigint 超出 JS 安全整数范围，不能回传 number）",
  })
  id: string;

  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty({ description: "主体快照：`user:<id>` / `system:schedule`" })
  principalId: string;

  @ApiProperty()
  capabilityId: string;

  @ApiProperty({ nullable: true, format: "uuid" })
  nodeId: string | null;

  @ApiProperty({ nullable: true, format: "uuid" })
  threadId: string | null;

  @ApiProperty({
    description: "参数摘要（sha256 十六进制，定长 64）；参数原值不落库、不返回",
  })
  argsHash: string;

  @ApiProperty({ enum: ["allow", "ask", "deny"] })
  decision: "allow" | "ask" | "deny";

  @ApiProperty({ nullable: true })
  reasonCode: string | null;

  @ApiProperty({
    nullable: true,
    enum: ["success", "failure", "rejected"],
    description: "执行结果回填（求值当下通常为 null；执行结束后回填）",
  })
  resultStatus: "success" | "failure" | "rejected" | null;

  @ApiProperty()
  createdAt: Date;
}

/**
 * `GET /audit-actions` 裸分页信封。
 *
 * 与 `GET /audit` 的 `{data,total}` 同源但**追加显式回显** `page` / `pageSize`：
 * 本端点默认页大小是 50（不是 20），调用方需要知道服务端实际采用的口径；
 * 边界钳制后的值也以此为准。
 */
export class PaginatedAuditActionsDto {
  @ApiProperty({ type: [AuditActionListItemDto] })
  data: AuditActionListItemDto[];

  @ApiProperty({ description: "同过滤条件下的真实总行数（不是当前页行数）" })
  total: number;

  @ApiProperty({ description: "钳制后的页码（1 起）" })
  page: number;

  @ApiProperty({ description: "钳制后的页大小（默认 50，上限 200）" })
  pageSize: number;
}
