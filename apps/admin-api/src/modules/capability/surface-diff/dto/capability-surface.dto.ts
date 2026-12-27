import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import {
  MAX_CODE_SAFETY_SCAN_FILES,
  type CapabilityDeclaredSurface,
  type CodeSafetyRuleId,
  type CodeSafetySeverity,
  type SurfaceWideningRiskLevel,
} from "../capability-surface.util";

export class DiffCapabilitySurfaceDto {
  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "升级前的能力 manifest 对象",
  })
  @IsObject()
  previousManifest!: Record<string, unknown>;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "升级后的能力 manifest 对象",
  })
  @IsObject()
  nextManifest!: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      "调用方已确认的升级后权限面 SHA-256 指纹；与 nextHash 匹配时清除 requiresConsent",
    example: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  acceptedSurfaceHash?: string;
}

export class CodeSafetyFileInputDto {
  @ApiProperty({
    description: "文件相对路径",
    example: "src/index.ts",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  path!: string;

  @ApiProperty({
    description: "文件文本内容",
    example: 'export function run() { return "ok"; }',
  })
  @IsString()
  content!: string;
}

export class ScanCapabilityCodeDto {
  @ApiProperty({
    type: [CodeSafetyFileInputDto],
    description: "待扫描的能力源码文件清单（最多 50 个文件、总计 512 KiB）",
  })
  @IsArray()
  @ArrayMaxSize(MAX_CODE_SAFETY_SCAN_FILES)
  @ValidateNested({ each: true })
  @Type(() => CodeSafetyFileInputDto)
  files!: CodeSafetyFileInputDto[];
}

export class CapabilityDeclaredSurfaceDto implements CapabilityDeclaredSurface {
  @ApiProperty({ type: [String] })
  tools!: string[];

  @ApiProperty({ type: [String] })
  egressHosts!: string[];

  @ApiProperty({ type: [String] })
  hooks!: string[];

  @ApiProperty({ type: [String] })
  mcpServers!: string[];

  @ApiProperty({ type: [String] })
  envKeys!: string[];

  @ApiProperty({ type: [String] })
  fsScopes!: string[];

  @ApiProperty({ type: [String] })
  dangerousFlags!: string[];
}

export class WideningConsentPayloadDto {
  @ApiProperty({ example: 409 })
  statusCode!: 409;

  @ApiProperty({ example: "CAPABILITY_SURFACE_WIDENING_CONSENT_REQUIRED" })
  code!: "CAPABILITY_SURFACE_WIDENING_CONSENT_REQUIRED";

  @ApiProperty({ description: "确认扩权必须回传的 nextHash" })
  requiredSurfaceHash!: string;

  @ApiProperty({ enum: ["none", "low", "medium", "high"] })
  riskLevel!: SurfaceWideningRiskLevel;

  @ApiProperty({ type: CapabilityDeclaredSurfaceDto })
  added!: CapabilityDeclaredSurfaceDto;

  @ApiProperty({ type: [String] })
  highRiskReasons!: string[];

  @ApiProperty()
  message!: string;
}

export class CapabilitySurfaceDiffResponseDto {
  @ApiProperty()
  hasWidening!: boolean;

  @ApiProperty({ type: CapabilityDeclaredSurfaceDto })
  added!: CapabilityDeclaredSurfaceDto;

  @ApiProperty({ type: CapabilityDeclaredSurfaceDto })
  removed!: CapabilityDeclaredSurfaceDto;

  @ApiProperty({ type: CapabilityDeclaredSurfaceDto })
  previousSurface!: CapabilityDeclaredSurfaceDto;

  @ApiProperty({ type: CapabilityDeclaredSurfaceDto })
  nextSurface!: CapabilityDeclaredSurfaceDto;

  @ApiProperty()
  previousHash!: string;

  @ApiProperty()
  nextHash!: string;

  @ApiProperty({ enum: ["none", "low", "medium", "high"] })
  riskLevel!: SurfaceWideningRiskLevel;

  @ApiProperty({ type: [String] })
  highRiskReasons!: string[];

  @ApiPropertyOptional({ type: String, nullable: true })
  acceptedSurfaceHash!: string | null;

  @ApiProperty()
  requiresConsent!: boolean;

  @ApiPropertyOptional({
    type: WideningConsentPayloadDto,
    nullable: true,
    description: "requiresConsent 为 true 时返回 409 契约载荷；否则为 null",
  })
  consent!: WideningConsentPayloadDto | null;
}

export class CodeSafetyFindingDto {
  @ApiProperty({
    enum: [
      "dynamic-code-eval",
      "child-process-shell-interpolation",
      "process-env-bulk-dump",
      "path-symlink-traversal",
      "unpinned-latest-spec",
      "runtime-env-tampering",
    ],
  })
  ruleId!: CodeSafetyRuleId;

  @ApiProperty({ enum: ["critical", "high", "medium", "low"] })
  severity!: CodeSafetySeverity;

  @ApiProperty()
  path!: string;

  @ApiProperty({ description: "1-based 行号；0 表示文件路径级命中" })
  line!: number;

  @ApiProperty()
  message!: string;
}

export class CapabilityCodeSafetyScanResponseDto {
  @ApiProperty()
  safe!: boolean;

  @ApiProperty({ minimum: 0, maximum: 100 })
  riskScore!: number;

  @ApiProperty()
  scannedFiles!: number;

  @ApiProperty()
  totalBytes!: number;

  @ApiProperty({ type: [CodeSafetyFindingDto] })
  findings!: CodeSafetyFindingDto[];
}

export class CapabilitySurfaceInspectResponseDto {
  @ApiProperty()
  key!: string;

  @ApiProperty()
  version!: string;

  @ApiProperty({ type: CapabilityDeclaredSurfaceDto })
  declaredSurface!: CapabilityDeclaredSurfaceDto;

  @ApiProperty()
  declaredSurfaceHash!: string;
}
