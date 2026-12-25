import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { EmployeeLocalFileAnalysis } from "./employee-local-file-analysis";
import {
  EmployeeLocalFileAnswerDto,
  EmployeeLocalFileAnswerResponseDto,
} from "./employee-local-file-analysis.dto";
import {
  CreateEmployeeLocalFileAccessDto,
  EmployeeLocalFileBindResponseDto,
  EmployeeLocalFileDecisionDto,
  EmployeeLocalFileDecisionResponseDto,
  EmployeeLocalFileNodeDto,
  EmployeeLocalFileRequestResponseDto,
} from "./employee-local-file-access.dto";
import { EmployeeLocalFileAccessService } from "./employee-local-file-access.service";

const NODE_TOKEN_HEADER = "x-acf-node-token";

@ApiTags("EmployeeDesk")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("employee-desk/local-file-access")
export class EmployeeLocalFileAccessController {
  constructor(
    private readonly access: EmployeeLocalFileAccessService,
    private readonly analysis: EmployeeLocalFileAnalysis,
  ) {}

  @Post("sessions/:sessionId")
  @WriteGuard("employee-local-file-access", { scope: "ownership" })
  @ApiOperation({ summary: "为本人的员工会话申请单次本地文件访问" })
  @ApiBody({ type: CreateEmployeeLocalFileAccessDto, required: false })
  @ApiCreatedResponse({ type: EmployeeLocalFileRequestResponseDto })
  create(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto?: CreateEmployeeLocalFileAccessDto,
  ): Promise<EmployeeLocalFileRequestResponseDto> {
    return this.access.create(sessionId, user, dto?.scope);
  }

  @Post(":requestId/bind")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("employee-local-file-access", { scope: "ownership" })
  @ApiOperation({ summary: "将本地文件访问申请绑定到个人桌面节点" })
  @ApiHeader({
    name: NODE_TOKEN_HEADER,
    required: true,
    description: "桌面节点凭据",
  })
  @ApiOkResponse({ type: EmployeeLocalFileBindResponseDto })
  bind(
    @Param("requestId", ParseUuidShapePipe) requestId: string,
    @Body() dto: EmployeeLocalFileNodeDto,
    @Headers(NODE_TOKEN_HEADER) nodeToken: unknown,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeLocalFileBindResponseDto> {
    return this.access.bind(requestId, user, dto.nodeId, nodeToken);
  }

  @Post(":requestId/decision")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("employee-local-file-access", { scope: "ownership" })
  @ApiOperation({ summary: "记录个人桌面节点上的本地文件访问决定" })
  @ApiHeader({
    name: NODE_TOKEN_HEADER,
    required: true,
    description: "桌面节点凭据",
  })
  @ApiOkResponse({ type: EmployeeLocalFileDecisionResponseDto })
  decide(
    @Param("requestId", ParseUuidShapePipe) requestId: string,
    @Body() dto: EmployeeLocalFileDecisionDto,
    @Headers(NODE_TOKEN_HEADER) nodeToken: unknown,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeLocalFileDecisionResponseDto> {
    return this.access.decide(
      requestId,
      user,
      dto.nodeId,
      nodeToken,
      dto.decision,
    );
  }

  @Post(":requestId/answer")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("employee-local-file-access", { scope: "ownership" })
  @ApiOperation({ summary: "根据一次性许可使用已确认的本地文本回答问题" })
  @ApiHeader({
    name: NODE_TOKEN_HEADER,
    required: true,
    description: "桌面节点凭据",
  })
  @ApiOkResponse({ type: EmployeeLocalFileAnswerResponseDto })
  answer(
    @Param("requestId", ParseUuidShapePipe) requestId: string,
    @Body() dto: EmployeeLocalFileAnswerDto,
    @Headers(NODE_TOKEN_HEADER) nodeToken: unknown,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeLocalFileAnswerResponseDto> {
    return this.analysis.answer(
      requestId,
      user,
      dto.nodeId,
      nodeToken,
      dto.question,
      dto.text,
    );
  }
}
