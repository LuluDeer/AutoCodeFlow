import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** 决议条目（写入面）。 */
export class MeetingDecisionInputDto {
  @ApiProperty({ maxLength: 2000 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  text: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "决议负责人（JWT 用户 id 字符串，可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  ownerUserId?: string | null;
}

/**
 * 行动项（写入面）。
 *
 * `taskId` 只为「编辑已有纪要时前端回传整行」而声明：服务端**不采信**客户端
 * 提交的 taskId，只在同下标且标题未变时保留既有任务链接（见 service）。
 */
export class MeetingActionItemInputDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "行动项负责人（JWT 用户 id 字符串，可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  ownerUserId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "截止时间（ISO 8601，可选）",
  })
  @IsOptional()
  @IsISO8601()
  dueAt?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "只读：已生成任务 id。客户端提交值不生效，仅保留同下标且标题未变的既有链接",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  taskId?: string | null;
}

/** 会议纪要的决议数组（带嵌套校验）。 */
export class MeetingDecisionListDto {
  @ApiProperty({ type: [MeetingDecisionInputDto], maxItems: 100 })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => MeetingDecisionInputDto)
  decisions: MeetingDecisionInputDto[];
}

/** 会议纪要的行动项数组（带嵌套校验）。 */
export class MeetingActionItemListDto {
  @ApiProperty({ type: [MeetingActionItemInputDto], maxItems: 100 })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => MeetingActionItemInputDto)
  actionItems: MeetingActionItemInputDto[];
}
