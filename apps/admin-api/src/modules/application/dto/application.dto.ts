import { PartialType, ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsString,
  IsOptional,
  IsObject,
  IsEnum,
  IsNotEmpty,
  IsBoolean,
  IsUUID,
  isUUID,
  MaxLength,
  Validate,
  ValidatorConstraint,
  ValidatorConstraintInterface,
  ValidationOptions,
  registerDecorator,
} from "class-validator";
import { ApplicationStatus } from "../entities/application.entity";
// P3-2（2026-10-25 审计）：env 载荷闸与部署面同口径（A-11：50 键/单值 4KB）。
import { DeploymentEnvSizeConstraint } from "./app-deployment.dto";
import { CONTROL_CHARS_RE } from "../../../common/utils/control-chars";

/**
 * C0/Cf 写面纵深防御（C0 审计）：判据复用 `common/utils/control-chars` 的单一
 * 事实源 `CONTROL_CHARS_RE`（与 Task.name 写面、输出侧日志净化共用同一字符类）。
 * webhook / executor-package / notification 的字段直接复用本 decorator，避免
 * 每个字段各写一份正则导致漂移；输出侧 `sanitizeLogText` 仍是独立兜底，本
 * 校验不替代它。
 *
 * 只判「有没有控制字符」，不叠加 Task.name 的「非空 / 首尾空白 / ≤255」规则：
 * description/title 等自由文本字段可以直接复用，中文 / emoji / 空格照常通过。
 * 非字符串交给 `@IsString` / `@IsOptional` 处理，这里不重复报错。
 */

@ValidatorConstraint({ name: "isControlCharFree", async: false })
export class IsControlCharFreeConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value !== "string") return true;
    return !CONTROL_CHARS_RE.test(value);
  }

  defaultMessage(): string {
    return "不能包含换行、控制符等不可见字符";
  }
}

/** 放在 `@IsString()` 之后：类型不对时先报类型错误。 */
export function IsControlCharFree(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: "isControlCharFree",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: IsControlCharFreeConstraint,
    });
  };
}

/**
 * C0 审计（env 嵌套写面）：env 是 `Record<string,string>`，值会落库 jsonb +
 * 读面掩码 + 推执行器。当前无日志插值路径（靠输出侧 sanitizeLogText 兜底），
 * 但 env 值可含 CRLF/ESC，将来新增日志即泄漏——属纵深防御缺口，在 DTO 写面
 * 入口把每个键/值的 C0/Cf 直接拒掉。
 *
 * 判据复用 `CONTROL_CHARS_RE` 单一事实源（与上面的标量字段、Task.name 写面、
 * 输出侧净化共用同一字符类），**不另写第二份正则**。与 P3-2 的
 * DeploymentEnvSizeConstraint 并列：本约束只管控制字符，50 键/单值 4KB 语义
 * 仍由体积闸负责；非对象形态交给 @IsObject/@IsOptional 把关，非字符串值交给
 * 体积闸的 typeof 检查，均不重复报错。
 */
@ValidatorConstraint({ name: "envControlCharFree", async: false })
export class EnvControlCharFreeConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return true; // 形态交给 @IsObject/@IsOptional 把关
    }
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      // Object.entries 的 key 恒为 string；val 的非 string 形态由体积闸拒绝。
      if (CONTROL_CHARS_RE.test(key)) return false;
      if (typeof val === "string" && CONTROL_CHARS_RE.test(val)) return false;
    }
    return true;
  }

  defaultMessage(): string {
    return "env 的键和值不能包含换行、控制符等不可见字符（C0/Cf）";
  }
}

/**
 * P3-2（2026-10-25 审计）：manifest 载荷体积红线（对照 CreateDeploymentDto
 * A-11 的 env 闸同口径）。manifest 是自由形状 jsonb（healthCheck 等嵌套对象、
 * 值不全是字符串，不能直接复用 DeploymentEnvSizeConstraint），故按序列化后
 * 总字节封顶——异常调用方不能再借 manifest 塞任意大的 jsonb 进列表读面与
 * 版本快照。64KB 对含健康探针声明的部署清单绰绰有余。
 */
export const APPLICATION_MANIFEST_MAX_BYTES = 65_536;

@ValidatorConstraint({ name: "applicationManifestSize", async: false })
export class ApplicationManifestSizeConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return true; // 非对象形态交给 @IsObject/@IsOptional 把关
    }
    try {
      return (
        Buffer.byteLength(JSON.stringify(value), "utf8") <=
        APPLICATION_MANIFEST_MAX_BYTES
      );
    } catch {
      return false; // 循环引用等不可序列化形态直接拒
    }
  }

  defaultMessage(): string {
    return `manifest must serialize to at most ${APPLICATION_MANIFEST_MAX_BYTES} bytes`;
  }
}

/**
 * C0 审计（manifest 嵌套写面纵深）：manifest 是自由形状 jsonb，此前只有
 * 64KB 总量闸，任意嵌套字符串值里的 C0/Cf 未在写面拦截。实证的消费点不止
 * healthCheck.path（已有消费侧闸）：`POST /applications/:id/sync-tasks` →
 * `syncTasksFromManifest` 取 `app.manifest.tasks[]`，`registerManifestTasks`
 * 失败分支把 `taskDef.name/.id` **原样插值**进 logger（application.service.ts
 * 的 `Task "${taskDef.name}" already exists` / `Failed to register task
 * "${taskDef.name}": ${msg}`）——其中 name 带 C0/Cf 还能经 Task 写面校验被拒、
 * 稳定触发该日志。故在写面递归拒掉所有字符串叶子（含对象键）里的 C0/Cf。
 *
 * 判据复用 `CONTROL_CHARS_RE` 单一事实源（与 IsControlCharFree / env 闸 /
 * 输出侧 sanitizeLogText 共用），**不另写第二份正则**。与 P3-2 的体积闸并列、
 * 职责不重叠：64KB 总量语义仍由 ApplicationManifestSizeConstraint 负责，本
 * 约束只管控制字符；非对象形态交给 @IsObject/@IsOptional，非字符串叶子跳过。
 * WeakSet 仅防循环引用导致递归爆栈（循环形态由体积闸拒绝），中文 / emoji /
 * URL / 占位符 ${VAR} 等合法值照常通过。
 */
@ValidatorConstraint({
  name: "applicationManifestControlCharFree",
  async: false,
})
export class ApplicationManifestControlCharFreeConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return this.walk(value, new WeakSet<object>());
  }

  private walk(node: unknown, seen: WeakSet<object>): boolean {
    if (typeof node === "string") return !CONTROL_CHARS_RE.test(node);
    if (node === null || typeof node !== "object") return true;
    if (seen.has(node)) return true; // 循环引用由体积闸拒绝；这里只防递归爆栈
    seen.add(node);
    for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
      if (CONTROL_CHARS_RE.test(key)) return false;
      if (!this.walk(val, seen)) return false;
    }
    return true;
  }

  defaultMessage(): string {
    return "manifest 的键和嵌套字符串值不能包含换行、控制符等不可见字符（C0/Cf）";
  }
}

/**
 * ADR-013：projectId 写面校验——'default'（默认项目选择器的语义值）、合法 UUID
 * 或 null/undefined 放行，其余字符串一律在 DTO 层 400，绝不让任意字符串进
 * uuid 列触发 PG 22P02 → 500。
 */
@ValidatorConstraint({ name: "applicationProjectId", async: false })
export class ApplicationProjectIdConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (value === null || value === undefined) return true;
    return value === "default" || (typeof value === "string" && isUUID(value));
  }

  defaultMessage(): string {
    return 'projectId 必须是 "default" 或合法 UUID';
  }
}

export class CreateApplicationDto {
  @ApiProperty({
    maxLength: 100,
    description: "唯一应用名称",
  })
  @IsString()
  @IsControlCharFree()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({ description: "应用描述" })
  @IsOptional()
  @IsString()
  @IsControlCharFree()
  @MaxLength(500)
  description?: string;

  @ApiProperty({
    example: "1.0.0",
    maxLength: 50,
    description: "应用版本号（上限对齐 UploadApplicationDto.version）",
  })
  @IsString()
  @IsControlCharFree()
  @IsNotEmpty()
  @MaxLength(50)
  version: string;

  @ApiProperty({
    example: "node",
    maxLength: 50,
    description: "运行时类型（上限对齐 UploadApplicationDto.runtime）",
  })
  @IsString()
  @IsControlCharFree()
  @IsNotEmpty()
  @MaxLength(50)
  runtime: string;

  // P3-2：长度闸按 entity 列形态给合理上限（列本身是无长度 varchar——闸在
  // DTO 层收口，防异常载荷落库进列表读面）。gitRepo/packageUrl 是 URL 形态
  // （2048 对 URL 宽裕）；gitCommit 允许完整 sha256（64）加余量；entrypoint
  // 对齐 CreateDeploymentDto.startCommand 的 2000。
  // C0 审计：以下自由文本字段同样补写面纵深，判据复用文件顶部的唯一
  // decorator；URL / 版本号等合法值不含 \p{Cc}/\p{Cf}，不会被误伤。
  @ApiPropertyOptional({ maxLength: 2048 })
  @IsOptional()
  @IsString()
  @IsControlCharFree()
  @MaxLength(2048)
  gitRepo?: string;
  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @IsControlCharFree()
  @MaxLength(255)
  gitBranch?: string;
  @ApiPropertyOptional({ maxLength: 128 })
  @IsOptional()
  @IsString()
  @IsControlCharFree()
  @MaxLength(128)
  gitCommit?: string;
  @ApiPropertyOptional({ type: Object })
  @IsOptional()
  @IsObject()
  // P3-2：manifest 载荷体积闸（见常量注释）。
  @Validate(ApplicationManifestSizeConstraint)
  // C0 审计：manifest 任意嵌套字符串/键的 C0/Cf 写面纵深（判据复用顶部单一正则）。
  @Validate(ApplicationManifestControlCharFreeConstraint)
  manifest?: Record<string, any>;
  @ApiPropertyOptional({ type: Object })
  @IsOptional()
  @IsObject()
  // P3-2：env 与部署面同口径（50 键/单值 4KB，A-11）。
  @Validate(DeploymentEnvSizeConstraint)
  // C0 审计：env 键/值嵌套写面的 C0/Cf 纵深，判据复用 CONTROL_CHARS_RE。
  @Validate(EnvControlCharFreeConstraint)
  env?: Record<string, string>;
  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @IsControlCharFree()
  @MaxLength(2000)
  entrypoint?: string;
  @ApiPropertyOptional({ maxLength: 2048 })
  @IsOptional()
  @IsString()
  @IsControlCharFree()
  @MaxLength(2048)
  packageUrl?: string;

  /** DEP-04: 部署审批流开关（开启后 deploy 冻结为待审批行，需第二人放行）。 */
  @ApiPropertyOptional({
    default: false,
    description: "DEP-04：新部署派发前是否需要第二人审批",
  })
  @IsOptional()
  @IsBoolean()
  approvalRequired?: boolean;

  /**
   * MUTEX-01（应用互斥组）：挂入的互斥组 id。null/不传 = 不参与互斥（默认，
   * 行为与引入前一致）。服务层校验组存在性（FK 只兜底，前置校验给 400 而非
   * 500）；同一组内的应用在同一台设备上互斥（组内并发数默认 1）。
   */
  @ApiPropertyOptional({
    nullable: true,
    description: "MUTEX-01：该应用加入的互斥组 ID（null = 不参与互斥）",
  })
  @IsOptional()
  @IsUUID()
  mutexGroupId?: string | null;

  /**
   * ADR-013：应用归属项目（'default' 或项目 UUID；null = 不分配）。
   * 不能直接用 @IsUUID——前端项目选择器会把默认项目传成 'default'；
   * 也不能裸收字符串——非 UUID 落 uuid 列会触发 PG 22P02 → 500。
   */
  @ApiPropertyOptional({
    nullable: true,
    example: "default",
    description: "归属项目：'default' 或项目 UUID（null = 不分配）",
  })
  @IsOptional()
  @Validate(ApplicationProjectIdConstraint)
  projectId?: string | null;
}

// PK-02（DEEP_REVIEW 0ef3bbe）: 手写 Optional 字段改为 PartialType(CreateApplicationDto)。
export class UpdateApplicationDto extends PartialType(CreateApplicationDto) {
  @ApiPropertyOptional({
    enum: ApplicationStatus,
    description: "应用状态",
  })
  @IsOptional()
  @IsEnum(ApplicationStatus)
  status?: ApplicationStatus;

  /** HMAC-SHA256 secret for webhook signature verification. Set to empty string to disable. */
  @ApiPropertyOptional({
    maxLength: 256,
    description:
      "用于 Webhook 签名校验的 HMAC-SHA256 secret。置为空字符串即关闭。",
  })
  @IsOptional()
  @IsString()
  @IsControlCharFree()
  @MaxLength(256)
  webhookSecret?: string;
}

/**
 * ARCH-003: multipart upload fields go through the global ValidationPipe
 * (whitelist + forbidNonWhitelisted) instead of bare @Body("name") strings,
 * so overlong/malformed fields are rejected with 400 before touching disk.
 */
export class UploadApplicationDto {
  @ApiProperty({
    maxLength: 100,
    description: "应用名称",
  })
  @IsString()
  @IsControlCharFree()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({
    example: "node",
    maxLength: 50,
    description: "运行时类型",
  })
  @IsOptional()
  @IsString()
  @IsControlCharFree()
  @MaxLength(50)
  runtime?: string;

  /**
   * 上传即产生版本（方案 A）。可选——不传时行为与既往完全一致（只替换包
   * 文件，不动版本号）。传了则把 application.version 抬到该值，并写一条
   * application_versions 快照，使详情页版本列表立刻可见。
   */
  @ApiPropertyOptional({
    example: "1.0.1",
    maxLength: 50,
    description:
      "本次上传要记录的版本号（例如 1.0.1）。省略则保持当前版本不变。",
  })
  @IsOptional()
  @IsString()
  @IsControlCharFree()
  @MaxLength(50)
  version?: string;

  @ApiPropertyOptional({
    nullable: true,
    example: "default",
    description: "归属项目：'default' 或项目 UUID（null = 不分配）",
  })
  @IsOptional()
  @Validate(ApplicationProjectIdConstraint)
  projectId?: string | null;
}

/**
 * 候选包 → 应用（`POST /applications/from-candidate-package`）。
 *
 * 桌面 agent 把 SOP 指派结果打成候选包上传到 `executor_packages`
 * （`POST /api/agent-collab/assignments/:id/candidate-package`，返回
 * `{ packageId, name, version }`）。本 DTO 是该包「进应用列表」的写面载荷：
 * 只有 `packageId` 必填，其余字段与 `/applications/upload` 的表单语义一致
 * （缺省值由控制器派生），长度/字符闸也与之同口径。
 */
export class PromoteCandidatePackageDto {
  @ApiProperty({
    description: "executor_packages.id（agent 上传的候选包）",
  })
  @IsString()
  @IsNotEmpty()
  // 非 UUID 落 uuid 列会触发 PG 22P02 → 500，故在 DTO 层先 400。
  @IsUUID()
  packageId: string;

  @ApiPropertyOptional({
    maxLength: 100,
    description: "目标应用名（缺省由候选包名派生，如 sop-<slug> → <slug>）",
  })
  @IsOptional()
  @IsString()
  @IsControlCharFree()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({
    example: "1.0.0",
    maxLength: 50,
    description:
      "目标版本（缺省 1.0.0——候选包版本带 +agent.<ts> 构建元数据，不直接沿用）",
  })
  @IsOptional()
  @IsString()
  @IsControlCharFree()
  @MaxLength(50)
  version?: string;

  @ApiPropertyOptional({
    nullable: true,
    example: "default",
    description: "归属项目：'default' 或项目 UUID（null = 不分配）",
  })
  @IsOptional()
  @Validate(ApplicationProjectIdConstraint)
  projectId?: string | null;
}
