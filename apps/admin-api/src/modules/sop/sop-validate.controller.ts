import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Logger,
  Optional,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from "@nestjs/swagger";
import { InjectDataSource } from "@nestjs/typeorm";
import { IsOptional, IsString, MaxLength } from "class-validator";
import { DataSource } from "typeorm";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { scanSopBody, summarizeSopScan } from "./sop-body-scan";
import {
  SopFrontMatterError,
  parseFrontMatterYaml,
  sopContentHash,
  validateFrontMatter,
  type SopFrontMatter,
} from "./sop-frontmatter";

const SOP_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;
const FRONT_MATTER_FENCE_RE = /^---\s*$/;
const FRONT_MATTER_END_RE = /^(?:---|\.\.\.)\s*$/;

export class ValidateSopRequestDto {
  @ApiProperty({
    description:
      "待校验的声明式 SOP 完整 Markdown 文本（含 YAML front-matter 与正文）",
    maxLength: 500_000,
  })
  @IsString()
  @MaxLength(500_000)
  markdownContent: string;

  @ApiPropertyOptional({
    description:
      "可选 SOP slug；传入后仅执行只读查询比对远端当前 contentHash（零写库）",
    example: "daily-report",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  slug?: string;

  @ApiPropertyOptional({
    description:
      "可选期望的 sha256 contentHash，用于 GitOps CI / 编辑器乐观并发比对",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  expectedHash?: string;
}

export class SopValidationErrorDto {
  @ApiProperty({ description: "机器可读错误码" })
  code: string;

  @ApiProperty({ description: "错误详情" })
  message: string;

  @ApiPropertyOptional({ description: "1-based 源码行号（若可定位）" })
  line?: number;
}

export class SopValidationWarningDto {
  @ApiProperty({ description: "机器可读告警码" })
  code: string;

  @ApiProperty({ description: "告警详情" })
  message: string;
}

export class SopValidateParsedMetaDto {
  @ApiPropertyOptional({
    description: "解析出的 target 配置",
    nullable: true,
    type: Object,
  })
  target: {
    application?: string;
    runtime?: string;
    manifestEntry?: string;
  } | null;

  @ApiProperty({ type: [String], description: "声明的能力域（capabilities）" })
  capabilities: string[];

  @ApiProperty({ description: "验收项数量（acceptance.length）" })
  acceptanceCount: number;

  @ApiProperty({
    type: [String],
    description: "约束中声明的域名白名单（constraints.allowedDomains）",
  })
  allowedDomains: string[];

  @ApiPropertyOptional({
    description: "约束中声明的最大执行时长（秒）",
    nullable: true,
    type: Number,
  })
  maxDurationSec: number | null;

  @ApiPropertyOptional({
    description: "澄清路由策略",
    nullable: true,
    type: Object,
  })
  clarification: {
    owner?: "center-agent" | "human";
    maxRounds?: number;
  } | null;

  @ApiProperty({
    description: "正文供应链安全扫描一行摘要（summarizeSopScan）",
  })
  scanSummary: string;

  @ApiProperty({ description: "扫描的正文行数" })
  scannedLines: number;
}

export class ValidateSopResponseDto {
  @ApiProperty({
    description: "是否通过发布级静态校验（errors 为空即为 true）",
  })
  valid: boolean;

  @ApiProperty({
    nullable: true,
    type: String,
    description:
      "sha256(stable(frontMatter + body))；front-matter 不可解析时为 null",
  })
  contentHash: string | null;

  @ApiPropertyOptional({
    description:
      "传入 slug 或 expectedHash 时返回：本地/期望哈希与远端最新内容哈希是否一致",
  })
  matchesRemoteHash?: boolean;

  @ApiProperty({ type: [SopValidationErrorDto] })
  errors: SopValidationErrorDto[];

  @ApiProperty({ type: [SopValidationWarningDto] })
  warnings: SopValidationWarningDto[];

  @ApiProperty({ type: SopValidateParsedMetaDto, nullable: true })
  parsedMeta: SopValidateParsedMetaDto | null;
}

interface SplitMarkdownResult {
  hasFrontMatter: boolean;
  unclosedFrontMatter: boolean;
  frontMatterYaml: string;
  bodyMarkdown: string;
  bodyStartLine: number;
}

function splitSopMarkdown(raw: string): SplitMarkdownResult {
  const normalized = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");

  if (lines.length === 0 || !FRONT_MATTER_FENCE_RE.test(lines[0])) {
    return {
      hasFrontMatter: false,
      unclosedFrontMatter: false,
      frontMatterYaml: "",
      bodyMarkdown: normalized,
      bodyStartLine: 1,
    };
  }

  let closingIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (FRONT_MATTER_END_RE.test(lines[i])) {
      closingIdx = i;
      break;
    }
  }

  if (closingIdx === -1) {
    return {
      hasFrontMatter: true,
      unclosedFrontMatter: true,
      frontMatterYaml: lines.slice(1).join("\n"),
      bodyMarkdown: "",
      bodyStartLine: lines.length + 1,
    };
  }

  return {
    hasFrontMatter: true,
    unclosedFrontMatter: false,
    frontMatterYaml: lines.slice(1, closingIdx).join("\n"),
    bodyMarkdown: lines.slice(closingIdx + 1).join("\n"),
    bodyStartLine: closingIdx + 2,
  };
}

function extractYamlErrorLine(message: string): number | undefined {
  const match = /at line (\d+)/i.exec(message) ?? /\((\d+):\d+\)/.exec(message);
  if (!match) return undefined;
  const line = Number(match[1]);
  return Number.isInteger(line) && line >= 1 ? line : undefined;
}

/**
 * 纯静态干跑校验函数（零 I/O、零写库）。
 * 复用 `sop-frontmatter.ts` 与 `sop-body-scan.ts` 的唯一事实源判据。
 */
export function validateSopMarkdownStatic(
  markdownContent: string,
): Omit<ValidateSopResponseDto, "matchesRemoteHash"> {
  const errors: SopValidationErrorDto[] = [];
  const warnings: SopValidationWarningDto[] = [];

  if (markdownContent.trim().length === 0) {
    return {
      valid: false,
      contentHash: null,
      errors: [
        {
          code: "SOP_CONTENT_EMPTY",
          message: "SOP Markdown 内容不能为空",
          line: 1,
        },
      ],
      warnings: [],
      parsedMeta: null,
    };
  }

  const split = splitSopMarkdown(markdownContent);
  let strictFrontMatter: SopFrontMatter | null = null;
  let metaFrontMatter: SopFrontMatter | null = null;

  if (!split.hasFrontMatter) {
    errors.push({
      code: "SOP_FRONTMATTER_MISSING",
      message: "缺少 YAML front-matter 区块（首行需以 --- 开始）",
      line: 1,
    });
  } else if (split.unclosedFrontMatter) {
    errors.push({
      code: "SOP_FRONTMATTER_UNCLOSED",
      message: "YAML front-matter 缺少结束分隔符 ---",
      line: 1,
    });
  } else {
    let rawFrontMatter: Record<string, unknown> | null = null;
    try {
      rawFrontMatter = parseFrontMatterYaml(split.frontMatterYaml);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const yamlLine = extractYamlErrorLine(message);
      errors.push({
        code: "SOP_FRONTMATTER_YAML_INVALID",
        message,
        line: yamlLine !== undefined ? 1 + yamlLine : 2,
      });
    }

    if (rawFrontMatter) {
      try {
        strictFrontMatter = validateFrontMatter(rawFrontMatter, {
          strict: true,
        });
        metaFrontMatter = strictFrontMatter;
      } catch (err) {
        const message =
          err instanceof SopFrontMatterError || err instanceof Error
            ? err.message
            : String(err);
        errors.push({
          code: "SOP_FRONTMATTER_SCHEMA_INVALID",
          message,
          line: 2,
        });
        // 宽松二次解析：即便缺少发布必填项（如 acceptance），仍提取元信息与域名白名单供正文扫描
        try {
          metaFrontMatter = validateFrontMatter(rawFrontMatter, {
            strict: false,
          });
        } catch {
          metaFrontMatter = null;
        }
      }
    }

    if (split.bodyMarkdown.trim().length === 0) {
      errors.push({
        code: "SOP_BODY_EMPTY",
        message: "SOP 正文不能为空",
        line: split.bodyStartLine,
      });
    }
  }

  const allowedDomains = metaFrontMatter?.constraints?.allowedDomains ?? [];
  const scanResult = scanSopBody({
    body: split.bodyMarkdown,
    allowedDomains,
  });
  const scanSummary = summarizeSopScan(scanResult);

  for (const finding of scanResult.findings) {
    const fileLine = split.bodyStartLine + finding.line - 1;
    if (finding.severity === "CRITICAL") {
      errors.push({
        code: `SOP_SCAN_${finding.rule}`,
        message: finding.message,
        line: fileLine,
      });
    } else if (finding.severity === "WARN") {
      warnings.push({
        code: `SOP_SCAN_${finding.rule}`,
        message: `第 ${fileLine} 行：${finding.message}`,
      });
    }
  }

  if (scanResult.suppressed.length > 0) {
    warnings.push({
      code: "SOP_SCAN_SUPPRESSED",
      message: `正文包含 ${scanResult.suppressed.length} 处显式安全扫描抑制（${scanSummary}）`,
    });
  }

  const hasNetworkActivity =
    allowedDomains.length > 0 ||
    scanResult.findings.some((f) => f.rule === "NET01");
  const capabilities = metaFrontMatter?.capabilities ?? [];
  if (
    metaFrontMatter &&
    hasNetworkActivity &&
    !capabilities.includes("http") &&
    !capabilities.includes("browser")
  ) {
    warnings.push({
      code: "SOP_CAPABILITY_NETWORK_UNDECLARED",
      message:
        "正文或约束涉及网络访问/域名白名单，建议在 capabilities 中声明 http 或 browser",
    });
  }

  const hashBaseFm = strictFrontMatter ?? metaFrontMatter;
  const contentHash = hashBaseFm
    ? sopContentHash(hashBaseFm, split.bodyMarkdown)
    : null;

  const parsedMeta: SopValidateParsedMetaDto | null = metaFrontMatter
    ? {
        target: metaFrontMatter.target ?? null,
        capabilities: [...capabilities],
        acceptanceCount: metaFrontMatter.acceptance.length,
        allowedDomains: [...allowedDomains],
        maxDurationSec: metaFrontMatter.constraints?.maxDurationSec ?? null,
        clarification: metaFrontMatter.clarification ?? null,
        scanSummary,
        scannedLines: scanResult.scannedLines,
      }
    : {
        target: null,
        capabilities: [],
        acceptanceCount: 0,
        allowedDomains: [],
        maxDurationSec: null,
        clarification: null,
        scanSummary,
        scannedLines: scanResult.scannedLines,
      };

  return {
    valid: errors.length === 0,
    contentHash,
    errors,
    warnings,
    parsedMeta,
  };
}

function resolveActor(user: RequestUser | undefined): {
  userId: number | null;
  isAdmin: boolean;
} {
  if (!user) return { userId: null, isAdmin: false };
  if (isApiKeyUser(user)) {
    const id = Number(user.userId);
    return {
      userId: Number.isInteger(id) && id > 0 ? id : null,
      isAdmin: false,
    };
  }
  const id = Number(user.id);
  return {
    userId: Number.isInteger(id) && id > 0 ? id : null,
    isAdmin: user.role === UserRole.ADMIN,
  };
}

/**
 * SOP 声明式干跑静态校验端点（零写库）。
 *
 * 供 `acf sop validate`（GitOps CI 门禁）与前端编辑器实时校验调用：
 * - 类级仅挂 `@UseGuards(JwtAuthGuard)`，不与 `@Roles` 共存；
 * - `POST /api/sop/validate` 显式登记 `@WriteGuard("sop", { scope: "authenticated" })`。
 */
@ApiTags("sop")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("sop")
export class SopValidateController {
  private readonly logger = new Logger(SopValidateController.name);

  constructor(
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
  ) {}

  @Post("validate")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("sop", { scope: "authenticated" })
  @ApiOperation({
    summary: "声明式 SOP 干跑静态校验（零写库）",
    description:
      "复用服务端 front-matter 严格 schema 校验、供应链安全扫描与 contentHash 计算；可选按 slug / expectedHash 执行只读远端哈希比对。",
  })
  @ApiOkResponse({ type: ValidateSopResponseDto })
  async validate(
    @Body() dto: ValidateSopRequestDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<ValidateSopResponseDto> {
    const base = validateSopMarkdownStatic(dto.markdownContent);
    const errors = [...base.errors];
    const warnings = [...base.warnings];

    const slug = dto.slug?.trim();
    const expectedHash = dto.expectedHash?.trim().toLowerCase();
    let matchesRemoteHash: boolean | undefined;

    if (slug) {
      if (!SOP_SLUG_RE.test(slug)) {
        errors.push({
          code: "SOP_SLUG_INVALID",
          message: "slug 只允许小写字母、数字与连字符，长度 1..128",
        });
      } else {
        const remoteLookup = await this.lookupRemoteContentHash(slug, user);
        if (remoteLookup.failed) {
          warnings.push({
            code: "SOP_REMOTE_LOOKUP_FAILED",
            message: `远端 SOP（slug=${slug}）哈希查询暂不可用，已跳过远端比对`,
          });
        } else if (!remoteLookup.hash) {
          matchesRemoteHash = false;
          warnings.push({
            code: "SOP_REMOTE_NOT_FOUND",
            message: `远端未找到可见 SOP（slug=${slug}）或尚无可比对的内容哈希`,
          });
        } else if (expectedHash) {
          matchesRemoteHash = remoteLookup.hash.toLowerCase() === expectedHash;
          if (!matchesRemoteHash) {
            warnings.push({
              code: "SOP_REMOTE_HASH_MISMATCH",
              message: `远端 SOP（slug=${slug}）当前哈希与 expectedHash 不一致`,
            });
          }
        } else {
          matchesRemoteHash = Boolean(
            base.contentHash &&
            remoteLookup.hash.toLowerCase() === base.contentHash.toLowerCase(),
          );
        }
      }
    } else if (expectedHash) {
      matchesRemoteHash = Boolean(
        base.contentHash && base.contentHash.toLowerCase() === expectedHash,
      );
      if (!matchesRemoteHash) {
        warnings.push({
          code: "SOP_EXPECTED_HASH_MISMATCH",
          message: "计算得到的 contentHash 与 expectedHash 不一致",
        });
      }
    }

    const response: ValidateSopResponseDto = {
      valid: errors.length === 0,
      contentHash: base.contentHash,
      ...(matchesRemoteHash !== undefined ? { matchesRemoteHash } : {}),
      errors,
      warnings,
      parsedMeta: base.parsedMeta,
    };
    return response;
  }

  /** 只读查询远端 SOP 当前内容哈希（优先已发布版本快照，其次可见工作副本）。 */
  private async lookupRemoteContentHash(
    slug: string,
    user: RequestUser | undefined,
  ): Promise<{ hash: string | null; failed: boolean }> {
    if (!this.dataSource) return { hash: null, failed: false };
    const actor = resolveActor(user);
    if (!actor.isAdmin && actor.userId === null) {
      return { hash: null, failed: false };
    }

    try {
      const sopRows = (await (actor.isAdmin
        ? this.dataSource.query(
            `SELECT id, "currentVersion", "frontMatterJson", "bodyMarkdown"
             FROM "sops"
             WHERE slug = $1
             LIMIT 1`,
            [slug],
          )
        : this.dataSource.query(
            `SELECT id, "currentVersion", "frontMatterJson", "bodyMarkdown"
             FROM "sops"
             WHERE slug = $1
               AND (status = 'published' OR "createdBy" = $2)
             LIMIT 1`,
            [slug, `user:${actor.userId}`],
          ))) as Array<{
        id: string;
        currentVersion: string | null;
        frontMatterJson: Record<string, unknown> | null;
        bodyMarkdown: string | null;
      }>;

      const sop = sopRows[0];
      if (!sop) return { hash: null, failed: false };

      if (sop.currentVersion) {
        const versionRows = (await this.dataSource.query(
          `SELECT "contentHash"
           FROM "sop_versions"
           WHERE "sopId" = $1 AND version = $2
           LIMIT 1`,
          [sop.id, sop.currentVersion],
        )) as Array<{ contentHash: string }>;
        if (versionRows[0]?.contentHash) {
          return { hash: versionRows[0].contentHash, failed: false };
        }
      }

      if (sop.frontMatterJson && typeof sop.bodyMarkdown === "string") {
        try {
          const fm = validateFrontMatter(sop.frontMatterJson, {
            strict: false,
          });
          return {
            hash: sopContentHash(fm, sop.bodyMarkdown),
            failed: false,
          };
        } catch {
          return { hash: null, failed: false };
        }
      }

      return { hash: null, failed: false };
    } catch (err) {
      this.logger.warn(
        `SOP validate remote hash lookup failed [slug=${slug}]: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { hash: null, failed: true };
    }
  }
}
