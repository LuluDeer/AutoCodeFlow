import { ApiProperty } from "@nestjs/swagger";
import { IsIn } from "class-validator";
import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";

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
