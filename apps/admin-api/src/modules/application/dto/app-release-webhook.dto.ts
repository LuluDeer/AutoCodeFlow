import { IsString, IsOptional, IsBoolean, MaxLength } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
// 写面 C0/Cf 判据只在 application.dto.ts 定义一次，这里直接复用。
import { IsControlCharFree } from "./application.dto";

export class AppReleaseWebhookDto {
  @ApiProperty({ description: "应用名称", maxLength: 100 })
  @IsString()
  @IsControlCharFree()
  @MaxLength(100)
  appName: string;

  @ApiProperty({ description: "新版本号，例如 1.2.3" })
  @IsString()
  @IsControlCharFree()
  version: string;

  @ApiPropertyOptional({ description: "Git 提交 SHA" })
  @IsString()
  @IsOptional()
  @IsControlCharFree()
  gitCommit?: string;

  @ApiPropertyOptional({ description: "Git 分支" })
  @IsString()
  @IsOptional()
  @IsControlCharFree()
  gitBranch?: string;

  @ApiPropertyOptional({
    default: false,
    description: "是否对所有 RUNNING 状态的部署触发滚动升级",
  })
  @IsBoolean()
  @IsOptional()
  triggerDeploy?: boolean;
}
