import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import {
  ClassifyShellDto,
  ClassifyShellResponseDto,
  ValidateOutputDto,
  ValidateOutputResponseDto,
} from "./dto/safety-classifiers.dto";
import { classifyReadOnlyShellCommand } from "./shell-readonly-classifier.util";
import { validateStructuredOutput } from "./structured-output-validator.util";

/**
 * Agent 安全分类与结构化输出校验 HTTP 面：`/agent/safety`。
 *
 * 两个端点均为纯零 I/O 无状态计算（不落库、不执行任何外部进程），
 * 仅使用 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`，
 * 不挂载 `@WriteGuard`。
 */
@ApiTags("Agent Safety Classifiers")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/safety")
export class SafetyClassifiersController {
  @Post("classify-shell")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "深度 Argv/Flag 零 I/O 只读 Shell 命令分类（含不可覆盖黑名单预检）",
    description:
      "按复合管道与引号语法拆解命令片段，拦截危险环境变量、非安全重定向、子 Shell 替换与危险子命令/标志，返回逐段判定与汇总结论。",
  })
  @ApiBody({ type: ClassifyShellDto })
  @ApiOkResponse({
    type: ClassifyShellResponseDto,
    description: "逐段与整条命令的安全分类结论",
  })
  @ApiBadRequestResponse({
    description: "command 缺失、非字符串或长度超出 1..16384",
  })
  classifyShell(@Body() dto: ClassifyShellDto): ClassifyShellResponseDto {
    return classifyReadOnlyShellCommand(dto.command);
  }

  @Post("validate-output")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "严格 JSON Schema（Draft 2020-12 子集）结构化输出校验与修复提示构造",
    description:
      "剔除原型污染键并拒绝 NaN/Infinity，按严格子集校验 payload，输出 JSON-Pointer 错因列表及确定性有界 repairPrompt。",
  })
  @ApiBody({ type: ValidateOutputDto })
  @ApiOkResponse({
    type: ValidateOutputResponseDto,
    description: "结构化输出校验结果、规范化载荷与自动修复提示",
  })
  @ApiBadRequestResponse({
    description: "请求体缺少合法的 schema 对象",
  })
  validateOutput(@Body() dto: ValidateOutputDto): ValidateOutputResponseDto {
    return validateStructuredOutput(dto.payload, dto.schema);
  }
}
