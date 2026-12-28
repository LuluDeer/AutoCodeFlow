import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import type { SkillScanState } from "../skill-security-scan.util";

/** 一条内容安全扫描发现（与 skill-security-scan.util.ts 的 SkillScanFinding 同形）。 */
export class CapabilitySecurityScanFindingDto {
  @ApiProperty({ description: "稳定 finding 码（不是 ErrorCode）" })
  code: string;

  @ApiProperty({ enum: ["warn", "blocked"] })
  severity: "warn" | "blocked";

  @ApiProperty({ description: "1-based 行号；0 = 文件级汇总提示" })
  line: number;

  @ApiProperty()
  message: string;

  @ApiPropertyOptional({ description: "目录扫描时的相对路径" })
  file?: string;
}

/** `GET|POST /capabilities/:id/versions/:versionId/security-scan` 的读模型。 */
export class CapabilitySecurityScanViewDto {
  @ApiProperty({ description: "所属能力 UUID" })
  capabilityId: string;

  @ApiProperty({ description: "capability_versions.id" })
  versionId: string;

  @ApiProperty({ description: "版本号" })
  version: string;

  @ApiProperty({
    enum: ["clean", "warn", "blocked"],
    description: "最近一次内容安全扫描状态（默认 clean）",
  })
  scanState: SkillScanState;

  @ApiProperty({ type: [CapabilitySecurityScanFindingDto] })
  scanFindings: CapabilitySecurityScanFindingDto[];
}
