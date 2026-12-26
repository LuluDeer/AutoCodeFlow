import { ApiProperty } from "@nestjs/swagger";
import type {
  EmployeeLocalFileAccessScope,
  EmployeeLocalFileAccessState,
} from "../../employee/local-file-access/employee-local-file-access.entity";

/**
 * 单条本地文件访问授权票据（只读投影，GET /users/:id/local-file-access）。
 *
 * 脱敏纪律：设备凭据指纹只暴露前 8 位前缀——完整机器令牌哈希、完整节点设备
 * 指纹都不下发；未绑定设备/节点的行对应前缀为 null。
 */
export class UserLocalFileAccessItemDto {
  @ApiProperty({ format: "uuid", description: "本地文件访问票据 ID" })
  requestId: string;

  @ApiProperty({ format: "uuid", description: "关联员工 ID" })
  employeeId: string;

  @ApiProperty({
    nullable: true,
    description: "关联员工名称（员工已归档/删除时为 null）",
  })
  employeeName: string | null;

  @ApiProperty({ format: "uuid", description: "关联会话 ID" })
  sessionId: string;

  @ApiProperty({ format: "uuid", description: "关联线程 ID" })
  threadId: string;

  @ApiProperty({
    format: "uuid",
    nullable: true,
    description: "绑定的个人桌面节点 ID",
  })
  nodeId: string | null;

  @ApiProperty({
    enum: ["created", "bound", "approved", "denied", "consumed"],
    description: "票据状态",
  })
  state: EmployeeLocalFileAccessState;

  @ApiProperty({ enum: ["file", "directory"], description: "授权范围" })
  scope: EmployeeLocalFileAccessScope;

  @ApiProperty({
    nullable: true,
    description: "设备凭据哈希前缀（前 8 位；票据未绑定时为 null）",
  })
  credentialHashPrefix: string | null;

  @ApiProperty({
    nullable: true,
    description: "节点设备指纹前缀（前 8 位；无节点绑定或指纹缺失时为 null）",
  })
  deviceFingerprintPrefix: string | null;

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "授权过期时间",
  })
  expiresAt: Date;

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "票据创建时间",
  })
  createdAt: Date;
}

/** GET /users/:id/local-file-access 的聚合响应。 */
export class UserLocalFileAccessListDto {
  @ApiProperty({ description: "被查询的用户 ID" })
  userId: number;

  @ApiProperty({ type: [UserLocalFileAccessItemDto] })
  items: UserLocalFileAccessItemDto[];
}
