/* ALLOW: Phase 2 remainingDailyRuns 四层配额读面在本服务内补批量层规则读取，非注释行 904 属本切片增量；拆分属独立任务。 */
import { Injectable, Logger, Optional, Inject } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";

import { AgentSessionService } from "../agent/runtime/agent-session.service";
import { AgentEventStreamService } from "../agent/runtime/agent-event-stream.service";
import { AuditService } from "../audit/audit.service";
import { Capability } from "../capability/entities/capability.entity";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { Employee } from "./entities/employee.entity";
import { EmployeeVersion } from "./entities/employee-version.entity";
import { EmployeeGrant } from "./entities/employee-grant.entity";
import { EmployeeGrantRequest } from "./entities/employee-grant-request.entity";
import { EmployeeFavorite } from "./entities/employee-favorite.entity";
import { EmployeeThreadService } from "./employee-thread.service";
import { EmployeeCloneService } from "./employee-clone.service";
import {
  EmployeeQuotaRules,
  hasQuotaRule,
  parseQuota,
} from "./employee-quota.util";
import {
  EmployeeQuotaLayerService,
  type EmployeeDeskQuotaLayerRules,
} from "./quota-layers/quota-layers.service";
import {
  RedisLockService,
  type Lock as RedisLock,
} from "../../common/services/redis-lock.service";
import {
  evaluateLayeredQuota,
  LayeredQuotaVerdict,
  QuotaLayerInput,
} from "./quota-layers/quota-layers.util";
import {
  EmployeeDeskStartSessionRequestDto,
  EmployeeDeskCapabilityDto,
} from "./dto/employee-desk.dto";
import {
  EmployeeDirectoryItemDto,
  EmployeeDirectoryListDto,
} from "./dto/employee-grant-request.dto";
import { EmployeeFavoriteResponseDto } from "./dto/employee-favorite.dto";

/** 工位列表默认/上限分页（§2.2A：默认 50、上限 100）。 */
const DESK_DEFAULT_PAGE_SIZE = 50;
/** R347 目录默认页大小（§2.1 A-2：默认 20、上限 100）。 */
const DIRECTORY_DEFAULT_PAGE_SIZE = 20;
const MAX_PROMPT_LENGTH = 4000;
const MAX_TITLE_LENGTH = 120;
/** 缺省标题里 prompt 截取长度（§2.2B-7：前 40 字）。 */
const TITLE_PROMPT_PREVIEW_LENGTH = 40;

/** 配额闸门持有的数据库锁句柄（无锁环境返回 null）。 */
interface QuotaLockHandle {
  release(): Promise<void>;
}

/** 工位行装配后的服务端形状（出参经 DTO 映射）。 */
export interface DeskItem {
  employeeId: string;
  name: string;
  title: string | null;
  avatar: string | null;
  currentVersion: { id: string; version: number; publishedAt: Date | null };
  grant: { id: string; expiresAt: Date | null };
  capabilities: { key: string; label: string }[];
  threadCount: number;
  lastActiveAt: Date | null;
  /** UTC 当日剩余会话数；null = 未配置 dailyRuns（不限）。 */
  remainingDailyRuns: number | null;
  /** 当前用户是否收藏该员工（个人偏好，不是授权）。 */
  favorite: boolean;
}

/**
 * P1 S2：把一条待裁决 decision 派生为聊天窗里的 `ask` 展示视图。
 *
 * 刻意放在工位服务而不是控制器：这是**展示派生**（同一事实的另一种投影），
 * 不新增/修改任何 API DTO 字段。桌面侧（S3）按无 `displayKind` 回落 text 的
 * 兼容规则渲染；后端只在 step 正文里带一个可解析的标记，供客户端识别请示卡。
 */
export interface EmployeeAskMessageView {
  displayKind: "ask";
  decisionId: string;
  question: string;
  options: { key: string; label: string }[];
  status: "proposed" | "decided" | "applied" | "superseded";
  slaAt: string | null;
}

export function deriveAskMessage(input: {
  id: string;
  question: string;
  options: { key: string; label: string }[];
  status: EmployeeAskMessageView["status"];
  slaAt: string | null;
}): EmployeeAskMessageView {
  return {
    displayKind: "ask",
    decisionId: input.id,
    question: input.question,
    options: input.options.map((o) => ({ key: o.key, label: o.label })),
    status: input.status,
    slaAt: input.slaAt,
  };
}

/** ask 视图 → step 正文（含 decisionId 的机器可读标记 + 人类可读摘要）。 */
export function formatAskStepContent(view: EmployeeAskMessageView): string {
  const choices = view.options.map((o) => `  ${o.key}. ${o.label}`).join("\n");
  return (
    `【请示】${view.question}\n${choices}\n` +
    `[[ask|decisionId=${view.decisionId}]]${JSON.stringify(view)}`
  );
}

/**
 * 员工工位 v1（切片 A）：面向使用者的「我的可用员工」读面 + 服务端强制的
 * 员工会话创建闸门 + 我的员工会话历史。
 *
 * ## 失败语义（fail-closed）
 *
 * - 工位列表：未发布 / 当前版本缺失或未发布 / 无 active grant / 授权过期 /
 *   E ∩ G 为空的员工一律不出现；交集为空时记 warn 后剔除。
 * - 启动会话：无授权 → 403 `EMPLOYEE_GRANT_MISSING`；交集为空 → 403
 *   `EMPLOYEE_NO_EFFECTIVE_CAPABILITY`；能力 key 缺失 → 400
 *   `EMPLOYEE_CAPABILITY_NOT_FOUND`（零会话落库）。
 *
 * ## 线程落库失败时的取舍（照抄 EmployeeRunService 清理纪律）
 *
 * 顺序刻意是 **建会话 → 建线程 → 写首条消息并入队 → 审计**：线程写入失败
 * 先 `sessions.finish(id, 'failed')` 条件写置 failed，再抛原错——不留 pending
 * 孤儿会话、不入队、不写 `employee.session.start` 审计。
 *
 * 审计走 @Optional 注入（同 EmployeeRunService 先例）：单测缺席时降级为仅日志。
 */
@Injectable()
export class EmployeeDeskService {
  private readonly logger = new Logger(EmployeeDeskService.name);

  /**
   * Redis 不可用时的进程级单通道队列：不同 key 也串行，避免用 TypeORM
   * 连接池连接等锁导致 pool 打满。正常生产路径优先 RedisLockService。
   */
  private globalQuotaQueue: Promise<void> = Promise.resolve();

  /**
   * Phase 2 四层配额闸门的跨实例串行化；SchedulerModule 已导出该 provider。
   * 直接 new 的单测没有 Nest 装配时保持 null，走进程级队列兜底。
   */
  @Optional()
  @Inject(RedisLockService)
  private readonly redisLock: RedisLockService | null = null;

  /**
   * 收藏仓储（R353）。用属性注入而非第 9 个构造器位置参数（体量守卫上限 8）；
   * @Optional 仅为既有单测装配保持可编译，生产由 EmployeeModule 的
   * TypeOrmModule.forFeature 注入，缺失时读面降级为未收藏。
   */
  @Optional()
  @InjectRepository(EmployeeFavorite)
  private favoriteRepo: Repository<EmployeeFavorite> | null = null;

  /**
   * P1 S1：分身取/建。同样用属性注入把构造器保持在 8 个位置参数内
   * （体量守卫上限）；`@Optional` 让既有直接 `new EmployeeDeskService(...)`
   * 单测装配继续可用（缺席时跳过分身逻辑），生产由 EmployeeModule 注入。
   */
  @Optional()
  @Inject(EmployeeCloneService)
  private clones: EmployeeCloneService | null = null;

  /**
   * Phase 2 三层配额配置读取与 node 归属校验。属性注入保持 8 个构造器位置
   * 参数不变；@Optional 让既有直接 `new EmployeeDeskService(...)` 单测装配
   * 继续可用（缺席 = 仅 grant 层旧行为）。
   */
  @Optional()
  @Inject(EmployeeQuotaLayerService)
  private quotaLayers: EmployeeQuotaLayerService | null = null;

  constructor(
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    @InjectRepository(EmployeeVersion)
    private readonly versionRepo: Repository<EmployeeVersion>,
    @InjectRepository(EmployeeGrant)
    private readonly grantRepo: Repository<EmployeeGrant>,
    @InjectRepository(Capability)
    private readonly capabilityRepo: Repository<Capability>,
    private readonly sessions: AgentSessionService,
    private readonly threads: EmployeeThreadService,
    private readonly stream: AgentEventStreamService,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * GET /api/employee-desk：我的可用员工列表。
   *
   * 查询为多条集合查询在服务层合并（grant → employee → version → capability
   * label → thread 聚合），逐键 `IN` 批量回填，无 N+1。
   */
  async listDesk(
    user: AuthUser,
    opts: { page?: number; pageSize?: number } = {},
  ): Promise<{
    data: DeskItem[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    const page = clampPage(opts.page);
    const pageSize = clampPageSize(opts.pageSize, DESK_DEFAULT_PAGE_SIZE);

    // 1) 该用户全部 active user 主体授权；过期授权在内存里 fail-closed 剔除。
    const grants = await this.grantRepo.find({
      where: { userId: user.id, principalKind: "user", status: "active" },
    });
    const activeGrants = grants.filter(
      (g) => !g.expiryAt || g.expiryAt.getTime() > Date.now(),
    );
    if (activeGrants.length === 0) {
      return { data: [], total: 0, page, pageSize };
    }
    const grantByEmployee = new Map(activeGrants.map((g) => [g.employeeId, g]));

    // 2) 已发布员工（且挂着当前版本指针），按授权员工集合收窄。
    const employees = await this.employeeRepo.find({
      where: { status: "published", id: In([...grantByEmployee.keys()]) },
    });

    // 3) 当前版本快照：一次性 IN 查，逐员工匹配 currentVersionId。
    const versions =
      employees.length > 0
        ? await this.versionRepo.find({
            where: { employeeId: In(employees.map((e) => e.id)) },
          })
        : [];

    const viable: {
      employee: Employee;
      grant: EmployeeGrant;
      version: EmployeeVersion;
      effective: string[];
    }[] = [];
    for (const employee of employees) {
      const grant = grantByEmployee.get(employee.id);
      if (!grant) continue;
      const version = employee.currentVersionId
        ? versions.find((v) => v.id === employee.currentVersionId)
        : undefined;
      if (!version || version.status !== "published") continue;

      const effective = this.intersectEffective(
        version.capabilitySet ?? [],
        grant.capabilitySubset ?? [],
      );
      if (effective.length === 0) {
        this.logger.warn(
          `employee desk: employee ${employee.id} has empty effective capability set; hidden from desk`,
        );
        continue;
      }
      viable.push({ employee, grant, version, effective });
    }

    // 4) 能力 label 批量回填（缺行 label = key，不隐藏，便于诊断）。
    const allKeys = [...new Set(viable.flatMap((v) => v.effective))];
    const capabilities =
      allKeys.length > 0
        ? await this.capabilityRepo.find({ where: { key: In(allKeys) } })
        : [];
    const labelByKey = new Map(capabilities.map((c) => [c.key, c.label]));

    // 5) 线程聚合：threadCount + lastActiveAt（员工 × 当前用户，user 主体）。
    const threadAgg = await this.threads.aggregateUserThreads(
      user.id,
      viable.map((v) => v.employee.id),
    );

    // 5) 配额用量：与线程聚合同款批量口径（一条 IN 查询，无 N+1）。
    const quotaUsage = await this.threads.aggregateQuotaUsage(
      user.id,
      viable.map((v) => v.employee.id),
    );

    // 5) Phase 2 四层配额读面：一次批量读 user / employee 层规则（无 N+1）。
    const quotaLayerRules =
      (await this.quotaLayers?.getRulesForTargetsBatch(
        user.id,
        viable.map((v) => v.employee.id),
      )) ?? new Map<string, EmployeeDeskQuotaLayerRules>();
    const userUsage =
      quotaLayerRules.size > 0
        ? await this.threads.aggregateUserQuotaUsage(user.id)
        : null;
    const employeeLayerToday = new Map<string, number>();
    if (quotaLayerRules.size > 0) {
      await Promise.all(
        viable.map(async ({ employee }) => {
          if (quotaLayerRules.get(employee.id)?.employee?.dailyRuns == null)
            return;
          const usage = await this.threads.aggregateEmployeeQuotaUsage(
            employee.id,
          );
          employeeLayerToday.set(employee.id, usage.today);
        }),
      );
    }

    // 6) 收藏集合：按当前用户一次 IN 批量回填，无 N+1。
    const favoriteIds = await this.findFavoriteEmployeeIds(
      user.id,
      viable.map((v) => v.employee.id),
    );

    const items: DeskItem[] = viable.map(
      ({ employee, grant, version, effective }) => {
        const agg = threadAgg.get(employee.id) ?? {
          count: 0,
          lastActiveAt: null,
        };
        const rules = parseQuota(grant.quota);
        return {
          employeeId: employee.id,
          name: employee.name,
          title: employee.title,
          avatar: employee.avatar,
          currentVersion: {
            id: version.id,
            version: version.version,
            publishedAt: version.publishedAt,
          },
          grant: { id: grant.id, expiresAt: grant.expiryAt },
          capabilities: effective.map((key) => ({
            key,
            label: labelByKey.get(key) ?? key,
          })),
          threadCount: agg.count,
          lastActiveAt: agg.lastActiveAt,
          remainingDailyRuns: this.remainingDailyRuns(
            rules,
            quotaLayerRules.get(employee.id),
            quotaUsage.get(employee.id)?.today ?? 0,
            userUsage?.today ?? null,
            employeeLayerToday.get(employee.id) ?? null,
          ),
          favorite: favoriteIds.has(employee.id),
        };
      },
    );

    // 排序：收藏优先（favorite DESC），同组内 lastActiveAt DESC NULLS LAST，再 name ASC。
    items.sort((a, b) => {
      if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
      if (a.lastActiveAt && b.lastActiveAt) {
        const cmp = b.lastActiveAt.getTime() - a.lastActiveAt.getTime();
        if (cmp !== 0) return cmp;
      } else if (a.lastActiveAt || b.lastActiveAt) {
        // 有值在前（NULLS LAST）。
        return a.lastActiveAt ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });

    const total = items.length;
    const start = (page - 1) * pageSize;
    return {
      data: items.slice(start, start + pageSize),
      total,
      page,
      pageSize,
    };
  }

  /**
   * `GET /api/employee-desk/directory`（R347 §2.1 A-2 / R350 §2.1 A-1）：已发布员工目录。
   *
   * 口径与工位一致：员工 `status='published'` 且 `current_version_id` 指向的版本
   * 仍为 `published`。每行附当前用户维度的 `grantState`（granted/pending/none）与
   * `pendingRequestId`；**只查当前用户自己的** grant/申请，不泄露他人。
   *
   * `q` 在已发布员工集合上做 name/title 大小写不敏感子串过滤（trim 后空串等价
   * 不过滤），分页与 total 均在过滤后计算；排序仍按 name localeCompare。
   *
   * 集合查询：员工 → 版本 → 能力 label → grant → pending 申请 → 收藏，逐项一次
   * `IN` 批量回填（无 N+1）。分页默认 20、上限 100。
   */
  async listDirectory(
    user: AuthUser,
    opts: { page?: number; pageSize?: number; q?: string } = {},
  ): Promise<EmployeeDirectoryListDto> {
    const page = clampPage(opts.page);
    const pageSize = clampPageSize(opts.pageSize, DIRECTORY_DEFAULT_PAGE_SIZE);
    const keyword = opts.q?.trim().toLowerCase() ?? "";

    const employees = await this.employeeRepo.find({
      where: { status: "published" },
    });
    const versions =
      employees.length > 0
        ? await this.versionRepo.find({
            where: { employeeId: In(employees.map((e) => e.id)) },
          })
        : [];
    const versionById = new Map(versions.map((v) => [v.id, v]));

    const viable = employees.filter((employee) => {
      if (!employee.currentVersionId) return false;
      return versionById.get(employee.currentVersionId)?.status === "published";
    });
    const filtered = keyword
      ? viable.filter((employee) => {
          const name = employee.name.toLowerCase();
          const title = (employee.title ?? "").toLowerCase();
          return name.includes(keyword) || title.includes(keyword);
        })
      : viable;
    const employeeIds = filtered.map((e) => e.id);

    const [grants, pendingRequests, capabilities, favoriteIds] =
      await Promise.all([
        employeeIds.length > 0
          ? this.grantRepo.find({
              where: {
                userId: user.id,
                principalKind: "user",
                status: "active",
                employeeId: In(employeeIds),
              },
            })
          : Promise.resolve([]),
        employeeIds.length > 0
          ? this.employeeRepo.manager.getRepository(EmployeeGrantRequest).find({
              where: {
                userId: user.id,
                status: "pending",
                employeeId: In(employeeIds),
              },
            })
          : Promise.resolve([]),
        employeeIds.length > 0
          ? this.capabilityRepo.find({
              where: {
                key: In([
                  ...new Set(
                    filtered.flatMap((employee) => {
                      const version = versionById.get(
                        employee.currentVersionId!,
                      );
                      return version?.capabilitySet ?? [];
                    }),
                  ),
                ]),
              },
            })
          : Promise.resolve([]),
        this.findFavoriteEmployeeIds(user.id, employeeIds),
      ]);

    const now = Date.now();
    const grantByEmployee = new Map<string, EmployeeGrant>();
    for (const grant of grants) {
      if (!grant.expiryAt || grant.expiryAt.getTime() > now) {
        grantByEmployee.set(grant.employeeId, grant);
      }
    }
    const pendingByEmployee = new Map<string, EmployeeGrantRequest>();
    for (const request of pendingRequests) {
      const existing = pendingByEmployee.get(request.employeeId);
      if (!existing || request.requestedAt > existing.requestedAt) {
        pendingByEmployee.set(request.employeeId, request);
      }
    }
    const labelByKey = new Map(capabilities.map((c) => [c.key, c.label]));

    const items: EmployeeDirectoryItemDto[] = filtered.map((employee) => {
      const version = versionById.get(employee.currentVersionId!)!;
      const pending = pendingByEmployee.get(employee.id);
      const granted = grantByEmployee.has(employee.id);
      const capabilityDtos: EmployeeDeskCapabilityDto[] = (
        version.capabilitySet ?? []
      ).map((key) => ({ key, label: labelByKey.get(key) ?? key }));
      return {
        employeeId: employee.id,
        name: employee.name,
        title: employee.title,
        avatar: employee.avatar,
        currentVersion: {
          id: version.id,
          version: version.version,
          publishedAt: version.publishedAt,
        },
        capabilities: capabilityDtos,
        grantState: granted ? "granted" : pending ? "pending" : "none",
        pendingRequestId: pending ? pending.id : null,
        favorite: favoriteIds.has(employee.id),
      };
    });
    // 排序：收藏优先（favorite DESC），同组内 name ASC（搜索过滤保持）。
    items.sort((a, b) => {
      if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const total = items.length;
    const start = (page - 1) * pageSize;
    return {
      data: items.slice(start, start + pageSize),
      total,
      page,
      pageSize,
    };
  }

  /**
   * PUT /api/employee-desk/:employeeId/favorite（R353 §2.1 A-2）：收藏员工。
   *
   * 员工存在 + 已发布校验与工位一致；写入 `INSERT ... ON CONFLICT DO NOTHING`
   * 幂等（重复收藏仍只有一行、回执恒 true）。收藏不改变 grant/申请语义。
   */
  async favorite(
    employeeId: string,
    user: AuthUser,
  ): Promise<EmployeeFavoriteResponseDto> {
    await this.requirePublishedEmployee(employeeId);
    await this.favoriteRepo!.createQueryBuilder()
      .insert()
      .into(EmployeeFavorite)
      .values({ userId: user.id, employeeId })
      .orIgnore()
      .execute();
    return { employeeId, favorite: true };
  }

  /**
   * DELETE /api/employee-desk/:employeeId/favorite（R353 §2.1 A-2）：取消收藏。
   *
   * 员工存在 + 已发布校验同 PUT；`DELETE` 幂等（无行时 affected=0 仍返回
   * `favorite:false`），不影响他人收藏行。
   */
  async unfavorite(
    employeeId: string,
    user: AuthUser,
  ): Promise<EmployeeFavoriteResponseDto> {
    await this.requirePublishedEmployee(employeeId);
    await this.favoriteRepo!.delete({ userId: user.id, employeeId });
    return { employeeId, favorite: false };
  }

  /**
   * POST /api/employee-desk/:employeeId/sessions：以员工身份开一场会话。
   *
   * 服务端顺序逐字对齐 §2.2B 的 1—11 步，一步不省；④ 与 ⑦ 之间额外插入
   * 配额闸门（§3.2 A-3），越界在零写入点 fail-closed。
   */
  async startSession(
    employeeId: string,
    dto: EmployeeDeskStartSessionRequestDto,
    user: AuthUser,
  ): Promise<{
    sessionId: string;
    threadId: string;
    status: string;
    kind: string;
    employee: { id: string; name: string; version: number };
  }> {
    // 1. 参数校验（DTO ValidationPipe 已守白名单/长度；服务层再守非空兜底）。
    const prompt = (dto.prompt ?? "").trim();
    if (prompt.length === 0 || prompt.length > MAX_PROMPT_LENGTH) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `prompt must be 1..${MAX_PROMPT_LENGTH} chars`,
      });
    }
    const title = dto.title?.trim() || undefined;
    if (title && title.length > MAX_TITLE_LENGTH) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `title must be <= ${MAX_TITLE_LENGTH} chars`,
      });
    }

    // 2. 员工存在 + 已发布。
    const employee = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    if (employee.status !== "published") {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_PUBLISHED, { employeeId });
    }

    // 3. 当前版本存在且 published。
    const version = employee.currentVersionId
      ? await this.versionRepo.findOne({
          where: { id: employee.currentVersionId, employeeId },
        })
      : null;
    if (!version || version.status !== "published") {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_PUBLISHED, { employeeId });
    }

    // 4. active grant（无授权 / 已撤销 / 已过期同码，不泄露细节差异）。
    const grantRow = await this.grantRepo.findOne({
      where: {
        employeeId,
        userId: user.id,
        principalKind: "user",
        status: "active",
      },
    });
    const grant =
      grantRow &&
      (!grantRow.expiryAt || grantRow.expiryAt.getTime() > Date.now())
        ? grantRow
        : null;
    if (!grant) {
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_MISSING, { employeeId });
    }

    // 4.1 nodeId（Phase 2）：提供时必须存在、personal、属于当前用户；
    //     不存在 / 他人 / shared 统一 403，不泄露差异。
    const nodeId = dto.nodeId ?? null;
    if (nodeId) {
      if (!this.quotaLayers) {
        throw new AppError(ErrorCode.EMPLOYEE_QUOTA_NODE_DENIED, { nodeId });
      }
      await this.quotaLayers.assertPersonalNodeOwner(nodeId, user.id);
    }

    // 4.2 四层 rules：user / employee / node 层缺失 = 空规则；grant 层沿用
    //     grant.quota。空层集合完全不查用量、不改变旧行为。
    const layerRules = await this.readQuotaLayerRules(
      user.id,
      employeeId,
      nodeId,
    );
    const grantRules = parseQuota(grant.quota);
    const needsQuota =
      hasQuotaRule(grantRules) ||
      hasQuotaRule(layerRules.user) ||
      hasQuotaRule(layerRules.employee) ||
      hasQuotaRule(layerRules.node);

    // 4.3 配额检查与「创建会话 + 建线程」在同一组 Redis 锁内串行化：user /
    //     employee / node / grant 键按固定序获取，10 并发 dailyRuns=3 恰好 3
    //     次通过；线程落库后立即释放。Redis 不可用/等待超时一律 fail-closed
    //     （503），绝不退回进程级队列（多副本下 dailyRuns 闸门会被并发绕过）。
    let quotaLock: QuotaLockHandle | null = null;
    let session: { id: string; status: string } | null = null;
    let threadId: string | null = null;
    let clone: { id: string } | null = null;
    try {
      if (needsQuota) {
        quotaLock = await this.acquireQuotaLocks(user.id, employeeId, nodeId);
        const verdict = await this.evaluateSessionQuota(
          user.id,
          employeeId,
          nodeId,
          layerRules,
          grantRules,
        );
        if (verdict.allowed === false) {
          const { layer, rule, used, limit, resetsAt } = verdict.binding;
          // 审计 best-effort：失败只 warn，不阻塞 429（复用既有 action，避免撞文档计数）。
          await this.writeAudit({
            resourceId: employeeId,
            detail: {
              action: "employee.session.start",
              result: "quota_exceeded",
              layer,
              rule,
              used,
              limit,
              resetsAt,
              cloneId: null,
              humanOwner: user.id,
            },
          });
          throw new AppError(ErrorCode.EMPLOYEE_QUOTA_EXCEEDED, {
            employeeId,
            layer,
            rule,
            used,
            limit,
            resetsAt,
          });
        }
      }

      // 4.6 P1 S1：按 (employeeId, 当前用户) 取/建分身；非 active 直接 403，
      //     零会话落库。锁定版本由 clone 记录（当前 published），会话线程写 clone_id。
      //     放在配额闸门之后：配额越界仍是「零写入 fail-closed」。
      clone = this.clones
        ? await this.clones.getOrCreate(employee.id, user.id)
        : null;

      // 5. effective = E ∩ G（G 空 = G 取 E）。
      const effective = this.intersectEffective(
        version.capabilitySet ?? [],
        grant.capabilitySubset ?? [],
      );
      if (effective.length === 0) {
        throw new AppError(ErrorCode.EMPLOYEE_NO_EFFECTIVE_CAPABILITY, {
          employeeId,
        });
      }

      // 6. 能力 key 存在性（缺失 400，零会话落库）。
      const existing = await this.capabilityRepo.find({
        where: { key: In(effective) },
      });
      const known = new Set(existing.map((c) => c.key));
      const missing = effective.filter((key) => !known.has(key));
      if (missing.length > 0) {
        throw new AppError(ErrorCode.EMPLOYEE_CAPABILITY_NOT_FOUND, {
          keys: missing.join(", "),
        });
      }

      // 7. 建会话（scope 空对象；上下文快照进 context）。
      const fallbackTitle = `${employee.name} · ${prompt.slice(0, TITLE_PROMPT_PREVIEW_LENGTH)}`;
      session = await this.sessions.create({
        kind: "employee_chat",
        triggerSource: "workbench",
        createdBy: `user:${user.id}`,
        title: title ?? fallbackTitle,
        context: {
          employeeId: employee.id,
          versionId: version.id,
          persona: version.personaPrompt,
          instruction: prompt,
          capabilitySet: effective,
          grantId: grant.id,
          projectId: employee.projectId ?? null,
          cloneId: clone?.id ?? null,
        },
        scope: {},
      });

      // 8. 建线程（必须在入队前；失败 fail-closed 置会话 failed 后抛原错）。
      try {
        const thread = await this.threads.createForSession({
          employeeId: employee.id,
          userId: user.id,
          employeeVersionId: version.id,
          cloneId: clone?.id ?? null,
          nodeId,
          sessionId: session.id,
          principalKind: "user",
          sessionCapabilities: effective,
          sessionResourceScope: employee.projectId
            ? `project:${employee.projectId}`
            : "global",
        });
        threadId = thread.id;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        try {
          await this.sessions.finish(session.id, "failed", {
            errorMessage: `employee_chat 会话锚点创建失败：${message}`,
          });
        } catch (cleanupErr: unknown) {
          this.logger.warn(
            `employee_chat ${session.id} failed-session cleanup failed: ` +
              (cleanupErr instanceof Error
                ? cleanupErr.message
                : String(cleanupErr)),
          );
        }
        this.logger.warn(
          `employee desk session aborted: agent_thread anchor creation failed for session ${session.id}: ${message}`,
        );
        throw err;
      }
    } finally {
      if (quotaLock) await quotaLock.release();
    }
    if (!session) {
      throw new Error("员工会话创建流程异常：session 未创建");
    }

    // 9. 首条消息并入队（唯一写入口；不手写 step、不重复入队）。
    await this.stream.sendMessageAndResume(session.id, {
      content: prompt,
      mode: "followup",
      actor: `user:${user.id}`,
    });

    // 10. 审计（best-effort，失败只 warn）。
    await this.writeAudit({
      resourceId: employee.id,
      detail: {
        actor: `employee:${employee.id}`,
        principal: `user:${user.id}`,
        capability: "employee.session.start",
        sessionId: session.id,
        threadId,
        versionId: version.id,
        grantId: grant.id,
        cloneId: clone?.id ?? null,
        humanOwner: user.id,
      },
    });

    // 11. 201。
    return {
      sessionId: session.id,
      threadId: threadId ?? "",
      status: session.status,
      kind: "employee_chat",
      employee: {
        id: employee.id,
        name: employee.name,
        version: version.version,
      },
    };
  }

  /**
   * GET /api/employee-desk/:employeeId/sessions：我的该员工会话历史。
   * 员工不存在 → 404；不要求当前仍有 grant（自己的历史仍可读）。
   */
  async listHistory(
    employeeId: string,
    user: AuthUser,
    opts: { page?: number; pageSize?: number } = {},
  ): Promise<
    Awaited<ReturnType<EmployeeThreadService["listMineForEmployee"]>>
  > {
    const employee = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    return this.threads.listMineForEmployee(employeeId, user.id, opts);
  }

  /**
   * 收藏写入口的发布校验：员工不存在 404、员工/当前版本未发布 409。
   * 与 startSession 的步骤 2–3 同口径，保证星标不会指向目录不可见的员工。
   */
  private async requirePublishedEmployee(
    employeeId: string,
  ): Promise<Employee> {
    const employee = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    if (employee.status !== "published") {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_PUBLISHED, { employeeId });
    }
    const version = employee.currentVersionId
      ? await this.versionRepo.findOne({
          where: { id: employee.currentVersionId, employeeId },
        })
      : null;
    if (!version || version.status !== "published") {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_PUBLISHED, { employeeId });
    }
    return employee;
  }

  /**
   * 当前用户对给定员工集合的收藏 id 集：一条 `user_id + employee_id IN (...)`
   * 查询（无 N+1）；仓储缺席或空集合返回空集。
   */
  private async findFavoriteEmployeeIds(
    userId: number,
    employeeIds: string[],
  ): Promise<Set<string>> {
    if (!this.favoriteRepo || employeeIds.length === 0) return new Set();
    const rows = await this.favoriteRepo.find({
      where: { userId, employeeId: In([...new Set(employeeIds)]) },
    });
    return new Set(rows.map((row) => row.employeeId));
  }

  /**
   * 有效能力 = E ∩ G：`G.capability_subset` 为空 ⇒ G = E；否则取交集。
   * 顺序保留员工版本能力集 E 的原始次序。
   */
  private intersectEffective(
    employeeSet: string[],
    grantSubset: string[],
  ): string[] {
    const subset = grantSubset.length === 0 ? employeeSet : grantSubset;
    const subsetSet = new Set(subset);
    return employeeSet.filter((key) => subsetSet.has(key));
  }

  /** 读取三层 rules；服务缺席（直接 new 的单测）时全部视为未配置。 */
  private async readQuotaLayerRules(
    userId: number,
    employeeId: string,
    nodeId: string | null,
  ): Promise<{
    user: EmployeeQuotaRules;
    employee: EmployeeQuotaRules;
    node: EmployeeQuotaRules;
  }> {
    const empty = (): EmployeeQuotaRules => parseQuota(null);
    if (!this.quotaLayers) {
      return { user: empty(), employee: empty(), node: empty() };
    }
    return this.quotaLayers.getRulesForTargets(userId, employeeId, nodeId);
  }

  /**
   * 单员工 remainingDailyRuns：无 quota layer 行 → 旧 grant 公式逐字一致；
   * 有层 → grant / user / employee 三层 dailyRuns 余量取最小，全 null → null，clamp ≥0。
   */
  private remainingDailyRuns(
    grantRules: EmployeeQuotaRules,
    layerRules: EmployeeDeskQuotaLayerRules | undefined,
    grantToday: number,
    userToday: number | null,
    employeeToday: number | null,
  ): number | null {
    if (layerRules === undefined) {
      return grantRules.dailyRuns === null
        ? null
        : Math.max(0, grantRules.dailyRuns - grantToday);
    }
    const candidates = [
      grantRules.dailyRuns === null ? null : grantRules.dailyRuns - grantToday,
      layerRules.user?.dailyRuns == null
        ? null
        : layerRules.user.dailyRuns - (userToday ?? 0),
      layerRules.employee?.dailyRuns == null
        ? null
        : layerRules.employee.dailyRuns - (employeeToday ?? 0),
    ].filter((value): value is number => value !== null);
    return candidates.length === 0
      ? null
      : Math.max(0, Math.min(...candidates));
  }

  /**
   * 只对配置了规则的层查用量，再交给纯函数四层取最小。grant 层用量沿用
   * 既有 `aggregateQuotaUsage`（employee × user），三层新用量走 SQL 聚合。
   */
  private async evaluateSessionQuota(
    userId: number,
    employeeId: string,
    nodeId: string | null,
    layerRules: {
      user: EmployeeQuotaRules;
      employee: EmployeeQuotaRules;
      node: EmployeeQuotaRules;
    },
    grantRules: EmployeeQuotaRules,
  ): Promise<LayeredQuotaVerdict> {
    const layers: QuotaLayerInput[] = [];
    if (hasQuotaRule(layerRules.user)) {
      layers.push({
        layer: "user",
        rules: layerRules.user,
        usage: await this.threads.aggregateUserQuotaUsage(userId),
      });
    }
    if (hasQuotaRule(layerRules.employee)) {
      layers.push({
        layer: "employee",
        rules: layerRules.employee,
        usage: await this.threads.aggregateEmployeeQuotaUsage(employeeId),
      });
    }
    if (nodeId && hasQuotaRule(layerRules.node)) {
      layers.push({
        layer: "node",
        rules: layerRules.node,
        usage: await this.threads.aggregateNodeQuotaUsage(nodeId),
      });
    }
    if (hasQuotaRule(grantRules)) {
      const usage = await this.threads.aggregateQuotaUsage(userId, [
        employeeId,
      ]);
      layers.push({
        layer: "grant",
        rules: grantRules,
        usage: usage.get(employeeId) ?? {
          today: 0,
          last30Days: 0,
          active: 0,
        },
      });
    }
    return evaluateLayeredQuota(layers);
  }

  /**
   * 获取 user / employee / node / grant 四类锁。
   *
   * 生产路径用 RedisLockService（不占 TypeORM 连接池），固定 key 序逐个
   * 获取；Redis 不可用/等待超时时释放已获取的锁并抛 503 fail-closed，
   * 避免静默降级为进程级队列在跨副本下失去互斥。仅无 DI 的直构单测夹具
   * 才走进程级单通道。两种情况都在 `QuotaLockHandle.release` 中释放。
   */
  private async acquireQuotaLocks(
    userId: number,
    employeeId: string,
    nodeId: string | null,
  ): Promise<QuotaLockHandle> {
    const employeeKey = String(employeeId).toLowerCase();
    const nodeKey = nodeId ? String(nodeId).toLowerCase() : null;
    const keys = [
      `employee-quota:user:${userId}`,
      `employee-quota:employee:${employeeKey}`,
      `employee-quota:grant:${employeeKey}:${userId}`,
      ...(nodeKey ? [`employee-quota:node:${nodeKey}`] : []),
    ].sort();
    // 生产由 EmployeeModule ← SchedulerModule 注入 RedisLockService；仅直构
    // 单测/真 PG 夹具未装配该 provider 时才用进程级单通道（不跨副本）。
    if (!this.redisLock) {
      const releaseLocal = await this.acquireGlobalQuotaLock();
      return { release: async () => releaseLocal() };
    }
    const redisLocks = await this.tryAcquireRedisLocks(keys);
    return {
      release: async () => {
        await this.releaseRedisLocks(redisLocks);
      },
    };
  }

  /** 尝试按排序后的 key 逐个取 Redis 锁；超时/异常释放已取的锁并 503 fail-closed。 */
  private async tryAcquireRedisLocks(keys: string[]): Promise<RedisLock[]> {
    const service = this.redisLock!;
    const acquired: RedisLock[] = [];
    let failure: string | null = null;
    try {
      for (const key of keys) {
        const lock = await this.acquireRedisLockWithWait(service, key);
        if (!lock) {
          failure = `wait timed out for ${key}`;
          break;
        }
        acquired.push(lock);
      }
    } catch (err: unknown) {
      failure = err instanceof Error ? err.message : String(err);
    }
    if (failure) {
      this.logger.warn(
        `employee quota redis lock unavailable (${failure}); fail-closed (503)`,
      );
      await this.releaseRedisLocks(acquired);
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE);
    }
    return acquired;
  }

  /**
   * 单把 Redis 锁的短轮询等待：`acquireLock` 的 NX 语义返回 null 表示当前
   * 被其他实例/请求持有；轮询不占 TypeORM 连接，30s 内拿不到则 fail-closed。
   */
  private async acquireRedisLockWithWait(
    service: RedisLockService,
    key: string,
  ): Promise<RedisLock | null> {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const lock = await service.acquireLock(key, 30_000);
      if (lock) return lock;
      if (Date.now() >= deadline) return null;
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
  }

  /** 释放 Redis 锁；单个释放失败只 warn，不阻塞其他锁/正常响应。 */
  private async releaseRedisLocks(locks: RedisLock[]): Promise<void> {
    for (const lock of locks.reverse()) {
      try {
        await lock.release();
      } catch (err: unknown) {
        this.logger.warn(
          `employee quota redis lock release failed: ` +
            (err instanceof Error ? err.message : String(err)),
        );
      }
    }
  }

  /**
   * 进程级全局单通道队列：不同 key 也串行。只在未装配 RedisLockService 的
   * 单测夹具中启用（不跨副本，禁止用于多副本生产）；不占数据库连接。
   */
  private async acquireGlobalQuotaLock(): Promise<() => void> {
    const previous = this.globalQuotaQueue;
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const tail = previous.then(() => gate);
    this.globalQuotaQueue = tail;
    await previous;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      releaseGate();
      if (this.globalQuotaQueue === tail) {
        this.globalQuotaQueue = Promise.resolve();
      }
    };
  }

  private async writeAudit(payload: {
    resourceId: string;
    detail: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action: "employee.session.start",
        resource: "employee",
        resourceId: payload.resourceId,
        detail: payload.detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for employee.session.start: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
