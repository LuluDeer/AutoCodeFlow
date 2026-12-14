import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";
import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";

/**
 * personal 节点注册（POST /api/nodes/register）。
 *
 * 安全口径（任务书 §2.2 / D-10）：
 *  - 接口只收**明文** `machineToken`，服务端用 `sha256` 计算 `machine_token_hash`；
 *  - 不暴露 `machineTokenHash` 字段——客户端传这个字段会被全局 ValidationPipe 的
 *    `forbidNonWhitelisted` 直接 400，不存在「客户端自带 hash 冒充服务端计算」的路径；
 *  - `deviceFingerprint` 是稳定硬件 ID（D-15），唯一索引 `uq_node_fingerprint`
 *    保证同一设备重复注册幂等。
 */
export class RegisterPersonalNodeDto {
  @ApiProperty({
    maxLength: 128,
    description: "稳定设备指纹（操作系统级硬件标识，全局唯一）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  deviceFingerprint: string;

  @ApiProperty({
    maxLength: 256,
    description: "设备明文令牌；服务端只持久化 sha256 摘要，永不存明文",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  machineToken: string;

  @ApiPropertyOptional({ maxLength: 32, description: "客户端版本号" })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  clientVersion?: string;
}

/**
 * 节点心跳（POST /api/nodes/:id/heartbeat）。
 *
 * 心跳是**可选**上报：缺省 `clientVersion` 表示「本次不上报版本」，服务端保留
 * 数据库旧值（不把未知版本盖成 NULL）。
 */
export class NodeHeartbeatDto {
  @ApiPropertyOptional({
    maxLength: 32,
    description: "客户端版本号（可选上报）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  clientVersion?: string;
}

/**
 * C4-b：ADMIN 把 personal 节点绑定到一台执行器（`POST /nodes/:id/executor`）。
 *
 * 只接受执行器 id；节点侧归属/形态由服务端校验，DTO 不暴露 owner / profile。
 */
export class BindNodeExecutorDto {
  @ApiProperty({ format: "uuid", description: "要绑定的执行器 id" })
  @IsUuidShape()
  executorId: string;
}
