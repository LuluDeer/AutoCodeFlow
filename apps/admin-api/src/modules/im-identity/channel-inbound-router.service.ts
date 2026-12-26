import { randomUUID } from "node:crypto";
import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, FindOptionsWhere, In, Repository } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { assertSafeHttpUrl } from "../../common/utils/safe-http.util";
import {
  CHANNEL_BINDINGS_LIST_DEFAULT_LIMIT,
  CHANNEL_BINDINGS_LIST_MAX_LIMIT,
  type ChannelRouteMatchType,
  type ChannelRouteRuleListDto,
  type ChannelRouteRuleViewDto,
  type ChannelSessionBindingListDto,
  type ChannelSessionBindingViewDto,
  type CreateChannelRouteRuleDto,
  type DeleteChannelRouteRuleResultDto,
  type ListChannelBindingsQueryDto,
  type ListChannelRouteRulesQueryDto,
  type TestChannelRouteMatchDto,
  type TestChannelRouteMatchResultDto,
  type UpdateChannelRouteRuleDto,
} from "./dto/channel-route.dto";
import {
  CHANNEL_ROUTE_MODES,
  CHANNEL_ROUTE_PLATFORMS,
  CHANNEL_ROUTE_WILDCARD_CHAT_ID,
  ChannelRouteRule,
  type ChannelRouteMode,
  type ChannelRoutePlatform,
} from "./entities/channel-route-rule.entity";
import { ChannelSessionBinding } from "./entities/channel-session-binding.entity";

/**
 * 员工对话派发端口 DI Token：
 * 供上层装配把 IM 入站消息路由到数字员工对话引擎，避免 `ImIdentityModule`
 * 反向依赖 `EmployeeModule` / `AgentModule` 制造模块循环依赖。
 */
export const EMPLOYEE_CHAT_DISPATCH_PORT = "EMPLOYEE_CHAT_DISPATCH_PORT";

/** 传给员工对话派发端口的入站消息契约。 */
export interface EmployeeChatDispatchInput {
  platform: ChannelRoutePlatform;
  externalChatId: string;
  externalThreadId: string;
  employeeId: string;
  userId: number;
  message: string;
  /** 若同一 IM 线程已有绑定会话，则透传既有 `sessionId` 以便复用上下文续聊。 */
  existingSessionId?: string | null;
  routeRuleId?: string;
}

/** 员工对话派发端口的返回契约。 */
export interface EmployeeChatDispatchResult {
  sessionId: string;
  reusedSession: boolean;
  status?: string;
}

/**
 * 可挂接的员工对话派发端口（由编排/应用层适配器实现并注册到 `EMPLOYEE_CHAT_DISPATCH_PORT`）。
 */
export interface EmployeeChatDispatchPort {
  dispatchInboundMessage(
    input: EmployeeChatDispatchInput,
  ): Promise<EmployeeChatDispatchResult>;
}

/** `resolveRoute` 的确定性匹配结果。 */
export interface ResolvedChannelRoute {
  matched: boolean;
  matchType: ChannelRouteMatchType;
  rule: ChannelRouteRule | null;
}

/** 线程 ↔ 会话绑定入参。 */
export interface BindOrLookupThreadSessionInput {
  platform: ChannelRoutePlatform;
  externalChatId: string;
  externalThreadId: string;
  employeeId: string;
  userId: number;
  /** 可选：调用方已预创建的会话 ID。 */
  sessionId?: string;
  /** 可选：仅当线程尚未绑定时才惰性调用以创建新会话，避免重复起空会话。 */
  resolveSessionId?: () => Promise<string>;
}

/** 线程 ↔ 会话绑定结果。 */
export interface ThreadSessionBindingResult {
  binding: ChannelSessionBinding;
  reused: boolean;
}

/** 高层入站路由与派发编排入参。 */
export interface RouteInboundMessageInput {
  platform: ChannelRoutePlatform;
  externalChatId: string;
  externalThreadId: string;
  userId: number;
  message: string;
}

/** 高层入站路由与派发编排结果。 */
export interface RouteInboundMessageResult {
  action: "preview_only" | "dispatched" | "dispatch_port_unwired";
  route: ResolvedChannelRoute;
  binding?: ChannelSessionBinding;
  sessionId?: string;
  reusedSession?: boolean;
  dispatchStatus?: string;
}

function isPgUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: unknown; driverError?: { code?: unknown } })
    ?.code;
  const driverCode = (err as { driverError?: { code?: unknown } })?.driverError
    ?.code;
  return code === "23505" || driverCode === "23505";
}

function normalizeNonEmpty(
  raw: string,
  field: string,
  maxLength: number,
): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `${field} 不能为空`,
    });
  }
  if (value.length > maxLength) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `${field} 长度不能超过 ${maxLength} 个字符`,
    });
  }
  return value;
}

function assertValidPlatform(platform: string): ChannelRoutePlatform {
  if (!(CHANNEL_ROUTE_PLATFORMS as readonly string[]).includes(platform)) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `不支持的 IM 路由平台：${String(platform)}`,
    });
  }
  return platform as ChannelRoutePlatform;
}

function assertValidMode(mode: string): ChannelRouteMode {
  if (!(CHANNEL_ROUTE_MODES as readonly string[]).includes(mode)) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `不支持的路由模式：${String(mode)}`,
    });
  }
  return mode as ChannelRouteMode;
}

function assertValidUuid(value: string, field: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!isUuidShape(trimmed)) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `${field} 必须是合法 UUID`,
    });
  }
  return trimmed;
}

/**
 * W47-4（MA-F5）：IM 入站员工路由与线程会话绑定服务。
 *
 * 职责：
 *  1. 路由规则 CRUD（仅 ADMIN 调用面，写面统一经 `assertSafeHttpUrl` 做 SSRF 防护）；
 *  2. `resolveRoute(platform, externalChatId)`：先精确匹配 `(platform, externalChatId)`，
 *     再回落 `(platform, '*')`，均要求 `enabled = true`；
 *  3. `bindOrLookupThreadSession(...)`：同一 IM 线程复用同一员工会话 `session_id`，
 *     并发冲突时按唯一索引 `(platform, external_chat_id, external_thread_id)` 幂等回查；
 *  4. 暴露可选 `EmployeeChatDispatchPort` 端口，避免与 `EmployeeModule`/`AgentModule` 成环。
 */
@Injectable()
export class ChannelInboundRouterService {
  private readonly logger = new Logger(ChannelInboundRouterService.name);
  private dispatchPort: EmployeeChatDispatchPort | null;

  constructor(
    @InjectRepository(ChannelRouteRule)
    private readonly ruleRepo: Repository<ChannelRouteRule>,
    @InjectRepository(ChannelSessionBinding)
    private readonly bindingRepo: Repository<ChannelSessionBinding>,
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
    @Optional()
    private readonly config?: ConfigService,
    @Optional()
    @Inject(EMPLOYEE_CHAT_DISPATCH_PORT)
    dispatchPort?: EmployeeChatDispatchPort,
  ) {
    this.dispatchPort = dispatchPort ?? null;
  }

  /**
   * 运行时挂接/替换员工对话派发端口（供 `AgentModule.onModuleInit` 无环装配），
   * 同时保持构造器 `@Optional() @Inject(EMPLOYEE_CHAT_DISPATCH_PORT)` 兼容。
   */
  setDispatchPort(port: EmployeeChatDispatchPort | null): void {
    this.dispatchPort = port;
  }

  getDispatchPort(): EmployeeChatDispatchPort | null {
    return this.dispatchPort;
  }

  private allowPrivateNetwork(): boolean {
    return (
      this.config?.get<boolean>("notification.allowPrivateNetwork") === true
    );
  }

  private async validateWebhookUrlOrNull(
    raw: string | null | undefined,
  ): Promise<string | null> {
    if (raw === undefined || raw === null) return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > 500) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "replyWebhookUrl 长度不能超过 500 个字符",
      });
    }
    await assertSafeHttpUrl(trimmed, {
      allowPrivateNetwork: this.allowPrivateNetwork(),
    });
    return trimmed;
  }

  /**
   * 容错只读补全员工名称：使用显式 `@InjectDataSource()` 参数化查询，
   * 不反向依赖 `EmployeeModule`；表不可用或单测无连接时静默回落空映射。
   */
  private async lookupEmployeeNames(
    employeeIds: string[],
  ): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    if (!this.dataSource || employeeIds.length === 0) return result;
    const uniqueIds = Array.from(
      new Set(employeeIds.filter((id) => isUuidShape(id))),
    );
    if (uniqueIds.length === 0) return result;
    try {
      const rows = (await this.dataSource.query(
        `SELECT "id", "name" FROM "employee" WHERE "id" = ANY($1::uuid[])`,
        [uniqueIds],
      )) as Array<{ id?: unknown; name?: unknown }>;
      for (const row of rows ?? []) {
        if (typeof row.id === "string" && typeof row.name === "string") {
          result.set(row.id, row.name);
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `[ChannelInboundRouter] employee name lookup skipped (fail-open): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return result;
  }

  private toRuleView(
    rule: ChannelRouteRule,
    employeeNames: Map<string, string>,
  ): ChannelRouteRuleViewDto {
    return {
      id: rule.id,
      platform: rule.platform,
      externalChatId: rule.externalChatId,
      name: rule.name,
      employeeId: rule.employeeId,
      employeeName: employeeNames.get(rule.employeeId) ?? null,
      mode: rule.mode,
      replyWebhookUrl: rule.replyWebhookUrl ?? null,
      enabled: rule.enabled,
      createdBy: rule.createdBy,
      createdAt: rule.createdAt,
      updatedAt: rule.updatedAt,
    };
  }

  private toBindingView(
    binding: ChannelSessionBinding,
    employeeNames: Map<string, string>,
  ): ChannelSessionBindingViewDto {
    return {
      id: binding.id,
      platform: binding.platform,
      externalChatId: binding.externalChatId,
      externalThreadId: binding.externalThreadId,
      sessionId: binding.sessionId,
      employeeId: binding.employeeId,
      employeeName: employeeNames.get(binding.employeeId) ?? null,
      userId: binding.userId,
      lastReceiptStatus: binding.lastReceiptStatus ?? null,
      lastReceiptAt: binding.lastReceiptAt ?? null,
      lastReceiptError: binding.lastReceiptError ?? null,
      createdAt: binding.createdAt,
      updatedAt: binding.updatedAt,
    };
  }

  async listRules(
    query?: ListChannelRouteRulesQueryDto,
  ): Promise<ChannelRouteRuleListDto> {
    const where: FindOptionsWhere<ChannelRouteRule> = {};
    if (query?.platform) {
      where.platform = assertValidPlatform(query.platform);
    }
    if (query?.employeeId) {
      where.employeeId = assertValidUuid(query.employeeId, "employeeId");
    }
    if (typeof query?.enabled === "boolean") {
      where.enabled = query.enabled;
    }

    const rows = await this.ruleRepo.find({
      where,
      order: { updatedAt: "DESC", createdAt: "DESC" },
    });
    const names = await this.lookupEmployeeNames(rows.map((r) => r.employeeId));
    return {
      items: rows.map((row) => this.toRuleView(row, names)),
      total: rows.length,
    };
  }

  async createRule(
    dto: CreateChannelRouteRuleDto,
    actorUserId: number,
  ): Promise<ChannelRouteRuleViewDto> {
    const platform = assertValidPlatform(dto.platform);
    const externalChatId = normalizeNonEmpty(
      dto.externalChatId,
      "externalChatId",
      160,
    );
    const name = normalizeNonEmpty(dto.name, "name", 120);
    const employeeId = assertValidUuid(dto.employeeId, "employeeId");
    const mode = dto.mode ? assertValidMode(dto.mode) : "employee_chat";
    const replyWebhookUrl = await this.validateWebhookUrlOrNull(
      dto.replyWebhookUrl,
    );
    const enabled = dto.enabled ?? true;

    if (!Number.isInteger(actorUserId) || actorUserId < 1) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "操作人用户 ID 非法",
      });
    }

    const duplicate = await this.ruleRepo.findOne({
      where: { platform, externalChatId },
    });
    if (duplicate) {
      throw new AppError(ErrorCode.RESOURCE_EXISTS);
    }

    const entity = this.ruleRepo.create({
      platform,
      externalChatId,
      name,
      employeeId,
      mode,
      replyWebhookUrl,
      enabled,
      createdBy: actorUserId,
    });

    let saved: ChannelRouteRule;
    try {
      saved = await this.ruleRepo.save(entity);
    } catch (err: unknown) {
      if (isPgUniqueViolation(err)) {
        throw new AppError(ErrorCode.RESOURCE_EXISTS);
      }
      throw err;
    }

    const names = await this.lookupEmployeeNames([saved.employeeId]);
    return this.toRuleView(saved, names);
  }

  async updateRule(
    id: string,
    dto: UpdateChannelRouteRuleDto,
  ): Promise<ChannelRouteRuleViewDto> {
    const existing = await this.ruleRepo.findOne({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`IM 路由规则 ${id} 不存在`);
    }

    const nextPlatform =
      dto.platform !== undefined
        ? assertValidPlatform(dto.platform)
        : existing.platform;
    const nextExternalChatId =
      dto.externalChatId !== undefined
        ? normalizeNonEmpty(dto.externalChatId, "externalChatId", 160)
        : existing.externalChatId;

    if (
      nextPlatform !== existing.platform ||
      nextExternalChatId !== existing.externalChatId
    ) {
      const conflict = await this.ruleRepo.findOne({
        where: { platform: nextPlatform, externalChatId: nextExternalChatId },
      });
      if (conflict && conflict.id !== existing.id) {
        throw new AppError(ErrorCode.RESOURCE_EXISTS);
      }
    }

    existing.platform = nextPlatform;
    existing.externalChatId = nextExternalChatId;

    if (dto.name !== undefined) {
      existing.name = normalizeNonEmpty(dto.name, "name", 120);
    }
    if (dto.employeeId !== undefined) {
      existing.employeeId = assertValidUuid(dto.employeeId, "employeeId");
    }
    if (dto.mode !== undefined) {
      existing.mode = assertValidMode(dto.mode);
    }
    if (dto.replyWebhookUrl !== undefined) {
      existing.replyWebhookUrl = await this.validateWebhookUrlOrNull(
        dto.replyWebhookUrl,
      );
    }
    if (dto.enabled !== undefined) {
      existing.enabled = Boolean(dto.enabled);
    }

    let saved: ChannelRouteRule;
    try {
      saved = await this.ruleRepo.save(existing);
    } catch (err: unknown) {
      if (isPgUniqueViolation(err)) {
        throw new AppError(ErrorCode.RESOURCE_EXISTS);
      }
      throw err;
    }

    const names = await this.lookupEmployeeNames([saved.employeeId]);
    return this.toRuleView(saved, names);
  }

  async deleteRule(id: string): Promise<DeleteChannelRouteRuleResultDto> {
    const existing = await this.ruleRepo.findOne({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`IM 路由规则 ${id} 不存在`);
    }
    await this.ruleRepo.remove(existing);
    return { deleted: true, id };
  }

  /**
   * 确定性路由解析：
   *  1. 先精确匹配启用中的 `(platform, externalChatId)`；
   *  2. 未命中则回落启用中的平台默认兜底 `(platform, '*')`；
   *  3. 均未命中返回 `{ matched: false, matchType: "none", rule: null }`。
   */
  async resolveRoute(
    platform: ChannelRoutePlatform,
    externalChatId: string,
  ): Promise<ResolvedChannelRoute> {
    const validPlatform = assertValidPlatform(platform);
    const normalizedChatId = normalizeNonEmpty(
      externalChatId,
      "externalChatId",
      160,
    );

    const candidates =
      normalizedChatId === CHANNEL_ROUTE_WILDCARD_CHAT_ID
        ? [CHANNEL_ROUTE_WILDCARD_CHAT_ID]
        : [normalizedChatId, CHANNEL_ROUTE_WILDCARD_CHAT_ID];

    const rows = await this.ruleRepo.find({
      where: {
        platform: validPlatform,
        externalChatId: In(candidates),
        enabled: true,
      },
    });

    if (normalizedChatId !== CHANNEL_ROUTE_WILDCARD_CHAT_ID) {
      const exact = rows.find((r) => r.externalChatId === normalizedChatId);
      if (exact) {
        return { matched: true, matchType: "exact", rule: exact };
      }
    }

    const wildcard = rows.find(
      (r) => r.externalChatId === CHANNEL_ROUTE_WILDCARD_CHAT_ID,
    );
    if (wildcard) {
      return { matched: true, matchType: "wildcard", rule: wildcard };
    }

    return { matched: false, matchType: "none", rule: null };
  }

  /** 管理面路由预演：模拟入站 platform + externalChatId，不触发派发、不落库。 */
  async testMatch(
    dto: TestChannelRouteMatchDto,
  ): Promise<TestChannelRouteMatchResultDto> {
    const platform = assertValidPlatform(dto.platform);
    const externalChatId = normalizeNonEmpty(
      dto.externalChatId,
      "externalChatId",
      160,
    );
    const resolved = await this.resolveRoute(platform, externalChatId);
    if (!resolved.rule) {
      return {
        matched: false,
        matchType: "none",
        platform,
        externalChatId,
        rule: null,
      };
    }
    const names = await this.lookupEmployeeNames([resolved.rule.employeeId]);
    return {
      matched: true,
      matchType: resolved.matchType,
      platform,
      externalChatId,
      rule: this.toRuleView(resolved.rule, names),
    };
  }

  /**
   * 同一 IM 线程 `(platform, externalChatId, externalThreadId)` 复用同一员工会话 ID。
   * 并发入站撞唯一约束（PG `23505`）时回查胜出记录，确保线程只绑定一个会话。
   */
  async bindOrLookupThreadSession(
    input: BindOrLookupThreadSessionInput,
  ): Promise<ThreadSessionBindingResult> {
    const platform = assertValidPlatform(input.platform);
    const externalChatId = normalizeNonEmpty(
      input.externalChatId,
      "externalChatId",
      160,
    );
    const externalThreadId = normalizeNonEmpty(
      input.externalThreadId,
      "externalThreadId",
      160,
    );
    const employeeId = assertValidUuid(input.employeeId, "employeeId");
    if (!Number.isInteger(input.userId) || input.userId < 1) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "userId 必须是正整数",
      });
    }

    const existing = await this.bindingRepo.findOne({
      where: { platform, externalChatId, externalThreadId },
    });
    if (existing) {
      return { binding: existing, reused: true };
    }

    const resolvedSessionId = input.sessionId
      ? assertValidUuid(input.sessionId, "sessionId")
      : input.resolveSessionId
        ? assertValidUuid(await input.resolveSessionId(), "sessionId")
        : randomUUID();

    const entity = this.bindingRepo.create({
      platform,
      externalChatId,
      externalThreadId,
      sessionId: resolvedSessionId,
      employeeId,
      userId: input.userId,
      lastReceiptStatus: null,
      lastReceiptAt: null,
      lastReceiptError: null,
    });

    try {
      const saved = await this.bindingRepo.save(entity);
      return { binding: saved, reused: false };
    } catch (err: unknown) {
      if (isPgUniqueViolation(err)) {
        const winner = await this.bindingRepo.findOne({
          where: { platform, externalChatId, externalThreadId },
        });
        if (winner) {
          return { binding: winner, reused: true };
        }
      }
      throw err;
    }
  }

  /**
   * 入站消息完整路由编排：
   *  - 命中 `preview_only` 或无规则 → 返回 `preview_only`（由调用方继续走只读预览）；
   *  - 命中 `employee_chat` 且已挂载 `EmployeeChatDispatchPort` → 查已有线程绑定并派发，
   *    首次派发成功后将 `(platform, chatId, threadId) ↔ sessionId` 持久化；
   *  - 命中 `employee_chat` 但未挂载派发端口 → 返回 `dispatch_port_unwired` 并告警（不静默吞错）。
   */
  async routeInboundMessage(
    input: RouteInboundMessageInput,
  ): Promise<RouteInboundMessageResult> {
    const route = await this.resolveRoute(input.platform, input.externalChatId);
    if (!route.matched || !route.rule || route.rule.mode === "preview_only") {
      return { action: "preview_only", route };
    }

    const platform = assertValidPlatform(input.platform);
    const externalChatId = normalizeNonEmpty(
      input.externalChatId,
      "externalChatId",
      160,
    );
    const externalThreadId = normalizeNonEmpty(
      input.externalThreadId,
      "externalThreadId",
      160,
    );

    const existing = await this.bindingRepo.findOne({
      where: { platform, externalChatId, externalThreadId },
    });

    if (!this.dispatchPort) {
      this.logger.warn(
        `[ChannelInboundRouter] route ${route.rule.id} matched employee_chat, but EMPLOYEE_CHAT_DISPATCH_PORT is not wired`,
      );
      return {
        action: "dispatch_port_unwired",
        route,
        binding: existing ?? undefined,
        sessionId: existing?.sessionId,
        reusedSession: Boolean(existing),
      };
    }

    const dispatched = await this.dispatchPort.dispatchInboundMessage({
      platform,
      externalChatId,
      externalThreadId,
      employeeId: route.rule.employeeId,
      userId: input.userId,
      message: input.message,
      existingSessionId: existing?.sessionId ?? null,
      routeRuleId: route.rule.id,
    });

    // 若旧绑定会话已终态、派发端口回退新建了新会话，则同步轮换线程绑定并重置回执状态，
    // 确保新会话终态时 ChannelReceiptDispatcherService 能按新 sessionId 命中回执投递。
    if (
      existing &&
      dispatched.sessionId &&
      dispatched.sessionId !== existing.sessionId
    ) {
      const nextSessionId = assertValidUuid(dispatched.sessionId, "sessionId");
      existing.sessionId = nextSessionId;
      existing.employeeId = route.rule.employeeId;
      existing.userId = input.userId;
      existing.lastReceiptStatus = null;
      existing.lastReceiptAt = null;
      existing.lastReceiptError = null;
      const rotated = await this.bindingRepo.save(existing);
      return {
        action: "dispatched",
        route,
        binding: rotated,
        sessionId: rotated.sessionId,
        reusedSession: false,
        dispatchStatus: dispatched.status,
      };
    }

    const bound = await this.bindOrLookupThreadSession({
      platform,
      externalChatId,
      externalThreadId,
      employeeId: route.rule.employeeId,
      userId: input.userId,
      sessionId: dispatched.sessionId,
    });

    return {
      action: "dispatched",
      route,
      binding: bound.binding,
      sessionId: bound.binding.sessionId,
      reusedSession: dispatched.reusedSession || bound.reused,
      dispatchStatus: dispatched.status,
    };
  }

  /** 管理面只读查询近期 IM 线程 ↔ 会话绑定及回执投递状态。 */
  async listBindings(
    query?: ListChannelBindingsQueryDto,
  ): Promise<ChannelSessionBindingListDto> {
    const where: FindOptionsWhere<ChannelSessionBinding> = {};
    if (query?.platform) {
      where.platform = assertValidPlatform(query.platform);
    }
    if (query?.employeeId) {
      where.employeeId = assertValidUuid(query.employeeId, "employeeId");
    }
    if (query?.sessionId) {
      where.sessionId = assertValidUuid(query.sessionId, "sessionId");
    }

    const rawLimit = query?.limit ?? CHANNEL_BINDINGS_LIST_DEFAULT_LIMIT;
    const take = Math.min(
      CHANNEL_BINDINGS_LIST_MAX_LIMIT,
      Math.max(1, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 50),
    );

    const [rows, total] = await this.bindingRepo.findAndCount({
      where,
      order: { updatedAt: "DESC", createdAt: "DESC" },
      take,
    });

    const names = await this.lookupEmployeeNames(rows.map((r) => r.employeeId));
    return {
      items: rows.map((row) => this.toBindingView(row, names)),
      total,
    };
  }
}
