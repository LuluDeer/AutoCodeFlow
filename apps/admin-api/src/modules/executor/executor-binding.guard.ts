import {
  Body,
  CanActivate,
  ExecutionContext,
  Injectable,
  Param,
  Post,
  SetMetadata,
  UseGuards,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Reflector } from "@nestjs/core";
import type { Repository } from "typeorm";
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
} from "@nestjs/swagger";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { AppError } from "../../common/errors/app-error";
import {
  AuthUser,
  ApiKeyUser,
  isApiKeyUser,
} from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { ExecutorService } from "./executor.service";
import { ExecutorBindingService } from "./executor-binding.service";
import { createHash } from "crypto";
import { AppDeployment } from "../application/entities/app-deployment.entity";
import { ExecutorRegisterForUserResponseDto } from "./dto/executor-register-for-user-response.dto";
import { ExecutorMineResponseDto } from "./dto/executor-mine-response.dto";
import { ExecutorBindingRequestResponseDto } from "./dto/executor-binding-request-response.dto";
import { ExecutorBindingDecisionResponseDto } from "./dto/executor-binding-decision-response.dto";
import type { ExecutorUserBindingBriefDto } from "./dto/executor-binding-shared.dto";

/**
 * Round4 O1：标记 guard 的资源场景。
 *
 * 为什么不复用 `params.id`：executor 场景的 `:id` 就是 executorId（Round3
 * 分支必须逐字保留），应用部署场景的 `:id` 是 deploymentId。两者语义不同，
 * 靠 controller 显式声明资源类型，guard 才不会把部署 id 当设备 id 判绑定。
 * `deploymentId` 参数名（若将来路由改名）也走同一分支。
 */
export const EXECUTOR_OWNERSHIP_RESOURCE_KEY = "executor-ownership-resource";
export type ExecutorOwnershipResource = "executor" | "deployment";
export const OwnershipResource = (resource: ExecutorOwnershipResource) =>
  SetMetadata(EXECUTOR_OWNERSHIP_RESOURCE_KEY, resource);

const ownershipReflector = new Reflector();

/**
 * Round3 D2 辅助面（放在 guard 文件而非 controller：controller 已在 size-cap
 * 基线上顶格）。AgentApproval.scope 的 DB 枚举只有 once/session，业务 scope
 * 落在 approvalKey 前缀 + toolName + preview.scope 三处，不伪造枚举外值。
 */
const EXECUTOR_BINDING_APPROVAL_PREFIX = "executor-binding:";
export const EXECUTOR_BINDING_TOOL_NAME = "executor-binding";
export const EXECUTOR_BINDING_POLICY_FINGERPRINT = createHash("sha256")
  .update("executor-binding:v1")
  .digest("hex");

export function buildExecutorBindingApprovalKey(
  executorId: string,
  userId: number,
): string {
  return `${EXECUTOR_BINDING_APPROVAL_PREFIX}${executorId}:${userId}`;
}

export function parseExecutorBindingApprovalKey(
  key: string,
): { executorId: string; userId: number } | null {
  const rest = key?.startsWith?.(EXECUTOR_BINDING_APPROVAL_PREFIX)
    ? key.slice(EXECUTOR_BINDING_APPROVAL_PREFIX.length)
    : "";
  const separator = rest.lastIndexOf(":");
  if (separator <= 0) return null;
  const executorId = rest.slice(0, separator);
  const rawUserId = rest.slice(separator + 1);
  if (!executorId || !/^\d+$/.test(rawUserId)) return null;
  const userId = Number(rawUserId);
  return Number.isSafeInteger(userId) && userId > 0
    ? { executorId, userId }
    : null;
}

/** AgentApproval.sessionId 是 UUID 列：从 approvalKey 派生稳定 v4 形状 UUID。 */
export function buildExecutorBindingSessionId(approvalKey: string): string {
  const bytes = Buffer.from(
    createHash("sha256").update(approvalKey).digest().subarray(0, 16),
  );
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function buildExecutorBindingPreview(
  executor: { id: string; appName?: string; address?: string },
  user: { id: number; username?: string },
): string {
  return JSON.stringify({
    scope: "executor-binding",
    executor: {
      id: executor.id,
      appName: executor.appName ?? null,
      address: executor.address ?? null,
    },
    user: { id: user.id, username: user.username ?? null },
  });
}

/** F-7：register-for-user 的显式字段白名单，source/evil 等客户端列绝不入 service。 */
export function pickExecutorRegisterPayload(
  body: Record<string, unknown>,
): Record<string, unknown> {
  const keys = [
    "appName",
    "address",
    "type",
    "version",
    "protocolVersion",
    "capabilities",
    "runtime",
    "maxConcurrentTasks",
    "maxConcurrent",
    "groupName",
    "tags",
    "description",
    "restartedAt",
    "startupId",
    "dispatchMode",
    "interpreters",
    "deviceFingerprint",
    "deployedApps",
    "installedPackages",
  ];
  return Object.fromEntries(
    keys.filter((k) => k in body).map((k) => [k, body[k]]),
  );
}

/**
 * Round3 D2 API Mixin（放在 guard 文件而非 controller：controller 已在 size-cap
 * 基线上顶格）。POST 路由无 `:id` 通配冲突；GET mine 由 controller 自己声明，
 * 保证注册在 `@Get(":id")` 之前。
 */
export abstract class ExecutorBindingApiBase {
  constructor(
    protected readonly bindingSvc: any,
    protected readonly bindingService: ExecutorBindingService | null,
    protected readonly approvals: any,
    protected readonly approvalRepo: any,
  ) {}

  @ApiBearerAuth("JWT")
  @UseGuards(JwtAuthGuard)
  @Roles(UserRole.USER, UserRole.ADMIN)
  @Post("register-for-user")
  @ApiOperation({ summary: "一键注册并绑定为我的设备" })
  @ApiResponse({ status: 201, type: ExecutorRegisterForUserResponseDto })
  async registerForUser(
    @Body()
    body: {
      appName: string;
      address: string;
      type?: string;
      version?: string;
      protocolVersion?: number;
      capabilities?: string[];
      runtime?: string[];
      maxConcurrentTasks?: number;
      maxConcurrent?: number;
      groupName?: string | null;
      tags?: string[] | null;
      description?: string | null;
      restartedAt?: string | null;
      startupId?: string | null;
      dispatchMode?: string;
      interpreters?: any[];
      deviceFingerprint?: string | null;
      deployedApps?: any[];
      installedPackages?: any[];
      source?: "login" | "direct";
    },
    @CurrentUser() user: AuthUser,
  ) {
    const executor = await this.bindingSvc.register(
      pickExecutorRegisterPayload(body),
    );
    // 装配缺失与「设备不存在」同形 404（fail-closed，不泄漏后端装配状态）。
    if (!this.bindingService || !executor?.id)
      throw new AppError("EXECUTOR_NOT_FOUND");
    const binding = await this.bindingService.bind(
      executor.id,
      user.id,
      "login",
    );
    return {
      executor,
      binding: {
        executorId: binding.executorId,
        userId: binding.userId,
        source: binding.source,
        bound: true,
      },
    };
  }

  @ApiResponse({ status: 200, type: ExecutorMineResponseDto, isArray: true })
  async mineImpl(user: AuthUser) {
    if (!this.bindingService) throw new AppError("EXECUTOR_NOT_FOUND");
    const bindings = await this.bindingService.listUserExecutors(user.id);
    const rows = await Promise.all(
      bindings.map(async (b) => {
        try {
          const e = await this.bindingSvc.findOne(b.executorId);
          return {
            ...e,
            name: e.appName,
            source: b.source,
            binding: {
              executorId: b.executorId,
              userId: user.id,
              source: b.source,
              createdAt: b.createdAt,
            },
          };
        } catch {
          return null;
        }
      }),
    );
    return rows.filter((r): r is NonNullable<typeof r> => r !== null);
  }

  @ApiBearerAuth("JWT")
  @UseGuards(JwtAuthGuard)
  @Roles(UserRole.USER, UserRole.ADMIN)
  @Post(":id/binding-request")
  @ApiOperation({ summary: "申请关联执行器" })
  @ApiParam({ name: "id", description: "执行器 ID" })
  @ApiResponse({ status: 201, type: ExecutorBindingRequestResponseDto })
  async requestBinding(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    if (!this.approvals)
      throw new AppError("AGENT_APPROVAL_NOT_FOUND", { approvalKey: "" });
    const executor = await this.bindingSvc.findOne(id);
    const approvalKey = buildExecutorBindingApprovalKey(id, user.id);
    const existing = await this.approvals.findByKey(approvalKey);
    const approval = await this.approvals.request({
      approvalKey,
      sessionId: buildExecutorBindingSessionId(approvalKey),
      toolName: EXECUTOR_BINDING_TOOL_NAME,
      reason: `用户 ${user.username} 申请关联执行器 ${executor.appName}`,
      argsDigest: createHash("sha256").update(approvalKey).digest("hex"),
      preview: buildExecutorBindingPreview(executor, user),
      policyFingerprint: EXECUTOR_BINDING_POLICY_FINGERPRINT,
    });
    return {
      approvalKey: approval.approvalKey,
      status: approval.status,
      approval,
      repeat: !!existing,
    };
  }

  @ApiBearerAuth("JWT")
  @UseGuards(JwtAuthGuard)
  @Roles(UserRole.ADMIN)
  @Post("binding-requests/:key/decide")
  @ApiOperation({ summary: "处置设备关联申请" })
  @ApiParam({ name: "key", description: "审批单 approvalKey" })
  @ApiBody({
    schema: {
      type: "object",
      required: ["decision"],
      properties: {
        decision: { type: "string", enum: ["grant", "deny"] },
        reason: { type: "string" },
      },
    },
  })
  @ApiResponse({ status: 201, type: ExecutorBindingDecisionResponseDto })
  async decideBindingRequest(
    @Param("key") key: string,
    @Body() body: { decision: "grant" | "deny"; reason?: string },
    @CurrentUser() user: AuthUser,
  ) {
    if (!this.approvals || !this.bindingService) {
      throw new AppError("AGENT_APPROVAL_NOT_FOUND", { approvalKey: key });
    }
    const parsed = parseExecutorBindingApprovalKey(key);
    // R16: 审批单里的 executorId 也做形状校验——审批单可能来自旧版本/手工
    // 构造，避免非法 id 进入 findOne/bind。
    if (!parsed || !isUuidShape(parsed.executorId)) {
      throw new AppError("AGENT_APPROVAL_NOT_FOUND", { approvalKey: key });
    }
    const approval = await this.approvals.findByKey(key);
    if (!approval || approval.toolName !== EXECUTOR_BINDING_TOOL_NAME) {
      throw new AppError("AGENT_APPROVAL_NOT_FOUND", { approvalKey: key });
    }
    const decision = body?.decision;
    if (decision !== "grant" && decision !== "deny") {
      throw new AppError("VALIDATION_FAILED", {
        detail: "审批动作只能是 grant 或 deny",
      });
    }
    // R16: deny 分支不查设备——设备被删后管理员仍须能否决审批单，否则
    // 审批行永久卡死（findOne 抛 404 导致连 deny 都走不到）。仅 grant
    // 分支需要存活设备来建立绑定。
    if (decision === "deny") {
      const denied = await this.approvals.decide(
        key,
        "denied",
        user.username,
        "deny",
      );
      if (!denied)
        throw new AppError("AGENT_APPROVAL_NOT_FOUND", { approvalKey: key });
      const reason =
        typeof body?.reason === "string" && body.reason.trim()
          ? body.reason.trim().slice(0, 2000)
          : "";
      if (reason && this.approvalRepo) {
        await this.approvalRepo.update(
          { approvalKey: key },
          { reason: `${approval.reason}\n拒绝理由：${reason}`.slice(0, 10000) },
        );
      }
      return {
        ok: true,
        approval: denied,
        binding: null as ExecutorUserBindingBriefDto | null,
        reason,
      };
    }
    // grant：设备不存在 ⇒ 404（与设备属主判定统一，不泄漏细节）。
    const executor = await this.bindingSvc.findOne(parsed.executorId);
    const granted = await this.approvals.decide(
      key,
      "granted",
      user.username,
      "grant",
    );
    if (!granted)
      throw new AppError("AGENT_APPROVAL_NOT_FOUND", { approvalKey: key });
    const binding = await this.bindingService.bind(
      executor.id,
      parsed.userId,
      "direct",
    );
    return {
      ok: true,
      approval: granted,
      binding: {
        executorId: binding.executorId,
        userId: binding.userId,
        source: binding.source,
        bound: true,
      },
    };
  }
}

/** 非属主与不存在统一 404。
 * Round3 D2：执行器属主守卫。
 *
 * 口径与 `executor.controller.ts:assertCanManageMetadata` / D1
 * `ExecutorBindingService.assertUserCanManage` 一致：
 * - ADMIN 直接放行（管理员后台全控制）；
 * - 其余主体必须在 executor_user_bindings 中有绑定；
 * - 未绑定与不存在统一 404，避免泄漏资源存在性。
 *
 * 路由参数优先 `executorId`，其次 `id`（既有 /executors/:id 写端点），
 * 最后 `address`（经 ExecutorService.findByAddress 解析为行 id）。
 *
 * Round4 O1：应用部署写面通过 `@OwnershipResource("deployment")` 标记场景，
 * 先把 params.deploymentId / params.id 当作 deploymentId 反查
 * app_deployments.executorId，再走与 Round3 完全相同的绑定判定；deploy 端点
 * 只有 appId 路径参数，设备由 dto.executorId 给出，按 body 解析。
 */
@Injectable()
export class ExecutorOwnershipGuard implements CanActivate {
  constructor(
    private readonly bindings: ExecutorBindingService,
    private readonly executors: ExecutorService,
    // @Optional 的 TS 形态仅为兼容 Round3 直接 new 的两参单测；生产由
    // ExecutorModule 已登记的 TypeOrmModule.forFeature([AppDeployment]) 注入。
    @InjectRepository(AppDeployment)
    private readonly deployments?: Repository<AppDeployment>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      params?: Record<string, string | undefined>;
      body?: { executorId?: string | null } | null;
      user?: AuthUser | ApiKeyUser | null;
    }>();
    const user = request?.user;
    // ADMIN 短路：既不查绑定也不查执行器（与 D1 assertUserCanManage 的 isAdmin 同形）。
    if (!isApiKeyUser(user) && user?.role === UserRole.ADMIN) return true;

    const params = request?.params ?? {};
    let executorId = params.executorId ?? params.id ?? null;
    // Round4 O1：场景标记只在 handler 上；未标记的 executor 端点逐字保留
    // 上面的解析顺序（executorId → id → address），不受新增分支影响。
    const handler =
      typeof context.getHandler === "function"
        ? context.getHandler()
        : undefined;
    const resource = handler
      ? ownershipReflector.get<ExecutorOwnershipResource | undefined>(
          EXECUTOR_OWNERSHIP_RESOURCE_KEY,
          handler,
        )
      : undefined;
    if (resource === "deployment") {
      const deploymentId = params.deploymentId ?? params.id;
      if (deploymentId && this.deployments) {
        const row = await this.deployments.findOne({
          where: { id: deploymentId },
          select: { id: true, executorId: true },
        });
        executorId = row?.executorId ?? null;
      } else if (!executorId) {
        // deploy：路径只有 appId，dto.executorId 是用户指定的目标设备。
        executorId = request?.body?.executorId ?? null;
      }
    }
    if (!executorId && params.address) {
      const executor = await this.executors.findByAddress(params.address);
      executorId = executor?.id ?? null;
    }
    if (!executorId) throw new AppError("EXECUTOR_NOT_FOUND");

    const userId = isApiKeyUser(user) ? user.userId : user?.id;
    if (!userId) throw new AppError("EXECUTOR_NOT_FOUND");
    const bound = await this.bindings.isBound(userId, executorId);
    if (!bound) throw new AppError("EXECUTOR_NOT_FOUND");
    return true;
  }
}
