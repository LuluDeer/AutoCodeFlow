import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from "class-validator";
import {
  CREDENTIAL_KINDS,
  type CredentialKind,
} from "../entities/user-credential.entity";
import {
  GRANT_SUBJECT_KINDS,
  type GrantSubjectKind,
} from "../entities/credential-grant.entity";

/** 我的凭据列表可选过滤条件（服务端 SQL 过滤，替代前端只过滤当前页）。 */
export class ListUserCredentialsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    description: "凭据形态过滤",
    enum: [...CREDENTIAL_KINDS],
  })
  @IsOptional()
  @IsIn(CREDENTIAL_KINDS)
  kind?: CredentialKind;

  @ApiPropertyOptional({
    description:
      "状态过滤：active 未撤销未过期 / revoked 已撤销 / expired 已过期",
    enum: ["active", "revoked", "expired"],
  })
  @IsOptional()
  @IsIn(["active", "revoked", "expired"])
  status?: "active" | "revoked" | "expired";
}

/** 凭据授权记录分页查询。 */
export class ListCredentialGrantsQueryDto extends PageQueryDto {}

/**
 * 创建凭据的请求体。
 *
 * `payload` 刻意声明成 `Record<string, string>`（而不是展开成 `username/password/...`）：
 * 不同 provider 的凭据形态差别太大（OAuth2 是 `refreshToken`，basic 是 `username` +
 * `password`，api_key 是 `key` + 可能的 `header`），把它写死成字段会让每接一个 provider
 * 都要改 DTO 与迁移。真正的形状约束在服务层（键名与长度）与 `kind` 的语义校验。
 *
 * ⚠️ `payload` 的**值**是明文——只在请求体里出现一次，落库即 `enc:v1:` 信封，
 * 读面永远只有掩码。
 */
export class CreateUserCredentialDto {
  @ApiProperty({
    description: "提供方键（小写标识，如 jira / smtp / openai）",
    example: "jira",
    maxLength: 64,
    pattern: "^[A-Za-z0-9][A-Za-z0-9._-]*$",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  providerKey: string;

  @ApiProperty({
    description: "用户自取的标签（同一 provider 下区分工作号/个人号）",
    example: "工作账号",
    maxLength: 64,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  label: string;

  @ApiProperty({
    description: "凭据形态：oauth2（refresh_token 等）/ api_key / basic",
    enum: CREDENTIAL_KINDS as unknown as string[],
  })
  @IsIn(CREDENTIAL_KINDS as unknown as string[])
  kind: CredentialKind;

  @ApiProperty({
    description: "凭据明文字段表（写入即加密；读面只回掩码）",
    type: "object",
    additionalProperties: { type: "string" },
    example: { username: "me@example.com", password: "s3cret" },
  })
  @IsObject()
  payload: Record<string, string>;

  @ApiPropertyOptional({
    description: "该凭据在提供方侧被授予的范围（仅元数据，不参与本服务判定）",
    type: [String],
    maxItems: 32,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  scopes?: string[];

  @ApiPropertyOptional({
    description: "过期时刻（ISO 8601）；省略 = 不按时间失效（仍可被撤销）",
    example: "2027-01-01T00:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string;
}

/** 轮换：换掉 payload（旧值当场作废，`version` +1）。 */
export class RotateUserCredentialDto {
  @ApiProperty({
    description: "新的凭据明文字段表（整份替换，不做逐键合并）",
    type: "object",
    additionalProperties: { type: "string" },
  })
  @IsObject()
  payload: Record<string, string>;

  @ApiPropertyOptional({
    description: "新的过期时刻（ISO 8601）；省略 = 沿用原值",
    example: "2027-06-30T00:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string;
}

/**
 * 撤销：可选原因。
 *
 * 长度上限 200 与迁移列宽一致；**写库前过 `sanitizeSecrets`**——原因框是最容易
 * 被粘进令牌的地方，而审计是 append-only（写进去就永久留着）。
 */
export class RevokeUserCredentialDto {
  @ApiPropertyOptional({
    description: "撤销原因（≤200 字；服务端脱敏后入库与写审计）",
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

/** 授权：把凭据授给某个主体，并限定可打的主机。 */
export class CreateCredentialGrantDto {
  @ApiProperty({
    description: "主体类型：user / employee / agent_session",
    enum: GRANT_SUBJECT_KINDS as unknown as string[],
  })
  @IsIn(GRANT_SUBJECT_KINDS as unknown as string[])
  subjectKind: GrantSubjectKind;

  @ApiProperty({
    description:
      "主体标识（user ⇒ 用户 id 十进制串；employee / agent_session ⇒ uuid）",
    maxLength: 128,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  subjectId: string;

  @ApiProperty({
    description:
      "主机白名单（每项 host[:port] 或 http(s)://host[:port]；任一项不合格整请求拒）",
    type: [String],
    minItems: 1,
    maxItems: 20,
    example: ["jira.example.com", "https://api.example.com:8443"],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Transform(({ value }) =>
    Array.isArray(value) ? value.map((v) => String(v).trim()) : value,
  )
  allow: string[];

  @ApiPropertyOptional({
    description: "授权自身的过期时刻（ISO 8601）；省略 = 随凭据一起失效",
    example: "2027-01-01T00:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string;
}
