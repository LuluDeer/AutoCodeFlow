import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import { PageQueryDto } from "../../../common/dto/pagination.dto";

/**
 * R38 / P0-4：`GET /api/installations` 的过滤 + 分页参数。
 *
 * 继承 `PageQueryDto`（只有 page/pageSize），与既有列表端点同形。
 *
 * 缺省语义（刻意，不是"随便返回全部"）：
 *   · 不传 `scopeType` ⇒ 收窄到**我自己的** user 作用域安装；
 *   · 传了 `scopeType` ⇒ `scopeId` 必须一起给，且调用者必须对该目标有访问权
 *     （否则 404，不透露目标存在性）。
 * ADMIN 可读任意作用域（治理读面），与 `GET /capabilities` 的 ADMIN 不收窄同口径。
 */
export class ListInstallationsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: ["user", "project", "employee"],
    description: "按安装作用域过滤：user | project | employee",
  })
  @IsOptional()
  @IsIn(["user", "project", "employee"])
  scopeType?: string;

  @ApiPropertyOptional({
    description: "作用域标识（传了 scopeType 就必须一起传）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  scopeId?: string;
}
