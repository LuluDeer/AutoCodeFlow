import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional } from "class-validator";
import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";

/** C6：申请本地文件访问时的可选请求体；缺省 scope='file'（旧调用不带 body 仍工作）。 */
export class CreateEmployeeLocalFileAccessDto {
  @ApiPropertyOptional({
    enum: ["file", "directory"],
    default: "file",
    description: "本地访问范围：file=单个文件（缺省），directory=整个目录",
  })
  @IsOptional()
  @IsIn(["file", "directory"])
  scope?: "file" | "directory";
}

export class EmployeeLocalFileNodeDto {
  @ApiProperty({ format: "uuid", description: "当前桌面节点 ID" })
  @IsUuidShape()
  nodeId: string;
}

export class EmployeeLocalFileDecisionDto extends EmployeeLocalFileNodeDto {
  @ApiProperty({ enum: ["approve", "deny"] })
  @IsIn(["approve", "deny"])
  decision: "approve" | "deny";
}

export class EmployeeLocalFileRequestResponseDto {
  @ApiProperty({ format: "uuid" })
  requestId: string;

  @ApiProperty({ type: String, format: "date-time" })
  expiresAt: string;
}

export class EmployeeLocalFileBindResponseDto {
  @ApiProperty()
  employeeName: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;
}

export class EmployeeLocalFileDecisionResponseDto {
  @ApiProperty({ enum: ["approved", "denied"] })
  state: "approved" | "denied";
}
