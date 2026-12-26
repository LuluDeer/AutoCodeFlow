import { ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

/**
 * R37-A4：`PATCH /api/executors/:id` 的运行时请求体 class DTO。
 *
 * 此前 @Body() 用内联 TS 类型（metatype = Object）——类型在运行时被擦除，
 * main.ts 的 `ValidationPipe({ whitelist, transform, forbidNonWhitelisted })`
 * 对该端点完全不生效，额外实体列与错误类型都能透传到 service.update。
 * 换成 class DTO 后：
 *   · 白名单外键（tokenHash / version / status / ...）在管道层 400；
 *   · `tags` 必须是字符串数组（非数组字符串会在 simple-array 列被拆成多标签）；
 *   · `groupName` / `description` / `tags` 的字节上限、禁逗号、禁控制字符与引号
 *     不放在 DTO（class-validator 的 MaxLength 按 UTF-16 码元计，与 register
 *     的 Buffer.byteLength 口径不同），统一由 service.update 复用
 *     `validateRegisterIdentityFields` 做**同一份判据**，保证 PATCH 与 register 同口径。
 *
 * 四个字段显式 `null` 保持既有清空语义（@IsOptional 放行 null）。
 */
export class ExecutorUpdateDto {
  @ApiPropertyOptional({
    description: "分组名（与 register 同口径，≤255 字节）",
  })
  @IsOptional()
  @IsString()
  groupName?: string | null;

  @ApiPropertyOptional({
    description: "标签列表（simple-array 列：元素禁含逗号，≤64 项 × 64 字节）",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[] | null;

  @ApiPropertyOptional({ description: "描述（与 register 同口径，≤300 字节）" })
  @IsOptional()
  @IsString()
  description?: string | null;

  @ApiPropertyOptional({
    description: "管理员人工备注（≤1000 字符；显式 null 清空；不参与派发判定）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  ownerNote?: string | null;

  @ApiPropertyOptional({
    description: "最大并发任务数（1..10000 整数；显式 null 清除上限）",
    nullable: true,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  maxConcurrentTasks?: number | null;
}
