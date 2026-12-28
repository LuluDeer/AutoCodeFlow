import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { createHash } from "crypto";
import {
  Between,
  FindOptionsWhere,
  LessThanOrEqual,
  MoreThanOrEqual,
  Repository,
  SelectQueryBuilder,
} from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { PaginatedEnvelope, paginate } from "../../common/dto/pagination.dto";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { CreateActivationDto } from "./dto/create-activation.dto";
import {
  ActivationOutcome,
  ActivationResult,
  CapabilityActivationLog,
} from "./entities/activation-log.entity";
import type { HardLimitDecision } from "./quota-limit";
import {
  QUOTA_HARD_LIMIT_GATE,
  type QuotaHardLimitGate,
} from "./quota-limit.gate";
import {
  CAPABILITY_SCOPE_GATE,
  type CapabilityScopeGate,
  type CapabilityScopeSet,
} from "./capability-scope.gate";
import {
  meterActivations,
  type CapabilityMeterRow,
  type DualMeterBasis,
  type MeasurementNote,
  type ProjectMeterRow,
  type RawActivationLog,
} from "./dual-meter";
import type { PriceReason, TokenSample } from "./price.dto";
import {
  assertAmountProjectionInvariant,
  convertToAmount,
  toPriceMap,
  PriceService,
} from "./price.service";
import { TokenSamplePort } from "./token-sample.port";
import {
  ACTIVATION_OWNERSHIP_PORT,
  type ActivationActor,
  type ActivationOwnershipPort,
} from "./activation-ownership.port";

/** 深度钳位：与 agent 域 canonicalJson 同款，避免恶意深嵌套参数爆栈。 */
const STABLE_MAX_DEPTH = 32;

/**
 * 确定性 JSON 序列化：**键排序**，故 `{a:1,b:2}` 与 `{b:2,a:1}` 得到同一串。
 *
 * 只做摘要输入，不承担 JSON 完整性（`undefined`/函数会被丢弃、`BigInt`/环引用
 * 不在调用方契约内）。数组保序；`undefined` 属性跳过（与 JSON.stringify 的
 * 对象行为一致）。超深嵌套折叠成哨兵串，保证边界闸之前不抛 RangeError。
 */
export function stableStringify(value: unknown, depth = 0): string {
  if (depth > STABLE_MAX_DEPTH) return '"[DEEP_NESTED]"';
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v, depth + 1)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v, depth + 1)}`)
    .join(",")}}`;
}

/** 参数摘要：sha256 hex（64 字符，恰落 varchar(64)），键序无关。 */
export function parametersDigest(parameters: unknown): string {
  return createHash("sha256")
    .update(stableStringify(parameters ?? {}))
    .digest("hex");
}

export interface ActivationQueryOptions {
  capabilityKey?: string;
  sessionId?: string;
  userId?: number;
  projectId?: string;
  username?: string;
  result?: ActivationResult;
  outcome?: ActivationOutcome;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface ActivationStatsEntry {
  capabilityKey: string;
  count: number;
  success: number;
  failure: number;
  blocked: number;
}

export interface ActivationProjectStat {
  projectId: string | null;
  count: number;
}

/**
 * N20 双口径统计（新增可选字段，既有 total/byCapability/byProject 逐字不变）。
 *
 * invocations = result ∈ {success,failure,blocked} 的调用次数；
 * successfulDeliveries = 仅 result=success 的次数；token/货币值恒 null。
 */
export interface ActivationStatsDualBasis {
  readonly basis: DualMeterBasis;
  readonly invocations: number;
  readonly successfulDeliveries: number;
  readonly skipped: number;
  readonly byCapability: CapabilityMeterRow[];
  readonly byProject: ProjectMeterRow[];
  readonly note: MeasurementNote;
  /** 成本归责：有 provider 实测样本才非 null；零样本/无关联一律 null（不编造）。 */
  readonly tokenSample: TokenSample | null;
  readonly currencyValue: number | null;
  readonly priceReason: PriceReason;
  readonly allocationNote: string;
}

export interface ActivationStats {
  total: number;
  byCapability: ActivationStatsEntry[];
  byProject: ActivationProjectStat[];
  /** N20：双口径计数；缺席即旧契约，前端既有看板不依赖此字段。 */
  dualBasis?: ActivationStatsDualBasis;
}

/**
 * N20：attributeCost 需要外部权重（相对份额）输入，当前没有业务权重来源；
 * 本批只暴露可复算计数，不编造分摊结果。
 */
export const ALLOCATION_NOTE =
  "attributeCost 未接线：相对份额分摊需外部权重配置，当前无业务权重来源；本字段只提供可复算的双口径计数。";

function toDate(value: string): Date {
  return new Date(value);
}

/**
 * 时间窗一致性闸：from <= to（闭区间，与 artifacts.listArtifactRows 同款 400 语义）。
 *
 * 修复前 from>to 时 `Between(from,to)` / `applyWindow` 生成 `>= late AND <= early`
 * 这种永假谓词，**静默返回空结果**——用户会以为「这段时间没有激活记录」，而实际
 * 是参数写反了。这里 fail-closed 抛 VALIDATION_FAILED(400)，让错误可见。
 *
 * 比较口径与下游完全一致：ISO 8601 串先解析成 UTC 瞬时再比毫秒数。非法串解析出
 * Invalid Date（NaN）时不在此报错（保持原有下游/DTO 处理语义），避免扩大改动面。
 */
function assertValidWindow(from?: string, to?: string): void {
  if (!from || !to) return;
  const fromMs = toDate(from).getTime();
  const toMs = toDate(to).getTime();
  if (!Number.isNaN(fromMs) && !Number.isNaN(toMs) && fromMs > toMs) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "from 不能晚于 to",
    });
  }
}

/**
 * N15：运行时能力激活日志服务。
 *
 * **append-only 是代码层契约**：本服务只暴露 `record`（INSERT）+ `query`/`stats`
 * （只读），**没有也不提供 update/delete**。不引入 DB 触发器（见迁移
 * 1790000000105 头注）——`audit_logs` 靠触发器守 append-only，本表靠「唯一写
 * 路径就是 append」达成同等语义：没有任何代码能改/删历史激活行。
 *
 * 明文参数不落库：`record` 只把 `parametersDigest` 交给 repo，`parameters`
 * 本身既不写列也不进 detail（本表无 detail 列）。
 *
 * N20 硬阈值：`record` 在 save 之前问轻量 gate（可选注入的结构面 token）。
 * 命中则先落一行 result='blocked' 审计"谁被拦了"，再抛 AppError；gate 缺席
 * 或任何判定异常一律 fail-open 放行（与 N14 代际/审计写入纪律一致）。
 */
@Injectable()
export class CapabilityActivationService {
  private readonly logger = new Logger(CapabilityActivationService.name);

  constructor(
    @InjectRepository(CapabilityActivationLog)
    private readonly repo: Repository<CapabilityActivationLog>,
    @Optional()
    @Inject(QUOTA_HARD_LIMIT_GATE)
    private readonly gate?: QuotaHardLimitGate,
    // N19 能力调用 scope 闸：追加到末尾（既有 spec 用定位参数装配，插中间会
    // 静默错位——R394 教训）。@Optional 缺席跳过，保持内部审计/内部调用行为。
    @Optional()
    @Inject(CAPABILITY_SCOPE_GATE)
    private readonly scopeGate?: CapabilityScopeGate,
    // 成本线 P1（第 93 轮）：顶层金额折算依赖。追加末尾 + @Optional——
    // R394 教训：既有 spec / 内部调用方用定位参数装配，插中间会静默错位。
    // 缺席时 stats 保持 dualReport 的 null/NO_TOKEN_SAMPLE 标缺，不崩看板。
    @Optional() private readonly prices?: PriceService | null,
    @Optional() private readonly tokenSamples?: TokenSamplePort | null,
    // R37 C3：HTTP 写面归属判定端口。追加末尾 + @Optional——既有定位参数装配不破；
    // 缺席时 actor 绑定路径对项目/session 归属 fail-closed（403），内部调用不变。
    @Optional()
    @Inject(ACTIVATION_OWNERSHIP_PORT)
    private readonly ownership?: ActivationOwnershipPort | null,
  ) {}

  /**
   * 唯一写路径：先过 scope 闸（fail-close），再过硬阈闸，最后落一行激活事实。
   *
   * `apiKeyScope` 是**可选调用参数**：仅当本次调用确实携带 API Key scope 词集时
   * 才过闸；内部调用（workbench/commit）无 key 上下文不传此参 → 跳过，避免把
   * 「能力调用鉴权」误做成「内部审计」而打断主链。DTO 不可改（写域外），故用
   * 调用参数显式表达，不臆造字段。
   *
   * R37 C3：`actor` 由 controller 从 req.user 归一后传入。传入时先做主体绑定与
   * 归属校验（零 save、零 gate 评估），并把 result / baselineMetric / improvement /
   * confirmed 收归服务端可信路径；不传 `actor` 仅用于进程内可信调用（保留原语义）。
   */
  async record(
    dto: CreateActivationDto,
    apiKeyScope?: CapabilityScopeSet,
    actor?: ActivationActor,
  ): Promise<CapabilityActivationLog> {
    // fail-close：携带 scope 且闸判定拒绝 ⇒ 403 类错误，零 save、不落库。
    if (
      this.scopeGate &&
      apiKeyScope !== undefined &&
      !this.scopeGate.canInvokeWithScope(apiKeyScope)
    ) {
      throw new AppError("API_KEY_SCOPE_DENIED", {
        reason: `调用 API 能力「${dto.capabilityKey}」需要 readonly + trigger 或 manage scope`,
      });
    }
    // 主体绑定 + 归属校验必须在配额闸之前：越权行绝不进入 stats / evaluateHardLimit，
    // 也不能借 gate 的 blocked 审计路径落库。
    const bound = actor ? await this.bindActor(dto, actor) : dto;
    if (this.gate) {
      let decision: HardLimitDecision | undefined;
      try {
        decision = await this.gate.evaluateHardLimit({
          capabilityKey: dto.capabilityKey,
          projectId: bound.projectId,
        });
      } catch (err: unknown) {
        // fail-open：配额判定故障不阻断正常激活。
        this.logger.warn(
          `[showback] hard-limit gate unavailable; fail-open for ${
            dto.capabilityKey
          }: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (decision?.blocked) {
        await this.writeBlockedAudit(bound);
        const m = decision.matched;
        const label = m
          ? `${m.scope}/${m.target} 用量 ${m.usage} ≥ 硬阈值 ${m.hardLimit}（窗口 ${m.windowDays} 天）`
          : "已配置的硬阈值";
        throw new AppError(ErrorCode.RATE_LIMITED, {
          detail: `调用超出硬阈值配额（${label}），已被拦截`,
        });
      }
    }
    // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写），不覆盖并发写入的既有状态
    return this.save(bound, actor ? "success" : (dto.result ?? "success"));
  }

  /**
   * R37 C3：把 HTTP 请求体绑定到已认证主体，返回净化后的落库 DTO。
   *
   * - 身份：非 ADMIN 传了与本人不同的 userId/username → 403；缺省由服务端从
   *   actor 补齐（JWT 取 id/username，API Key 取 userId、username 为 null）。
   *   ADMIN 可为他人代写，未指定对应字段时回落到自身（代写他人 userId 时不把
   *   管理员自己的 username 贴到对方身上）。
   * - projectId：非 ADMIN 必须具 editor+ 角色（ProjectAccessService 口径）；
   *   无 projectId 时上面已把 userId 钉死为本人，只能记自己的记录。
   * - sessionId：非 ADMIN 必须属于本人（agent_sessions / sops 的 createdBy）。
   * - 服务端可信字段：客户端自报 result / baselineMetric / improvement /
   *   confirmed 一律 400（不静默丢弃，避免调用方误以为已生效）；result 只有
   *   gate 放行=success 或 gate 命中=blocked 两种来源，blocked 不能由客户端写。
   */
  private async bindActor(
    dto: CreateActivationDto,
    actor: ActivationActor,
  ): Promise<CreateActivationDto> {
    if (!Number.isInteger(actor.userId) || actor.userId <= 0) {
      throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    }
    if (
      dto.result != null ||
      dto.baselineMetric != null ||
      dto.improvement != null ||
      dto.confirmed != null
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail:
          "result / baselineMetric / improvement / confirmed 由服务端可信路径写入，HTTP 写入口不接受客户端自报",
      });
    }
    if (!actor.isAdmin) {
      if (dto.userId != null && Number(dto.userId) !== actor.userId) {
        throw new AppError(ErrorCode.USER_UPDATE_SELF_ONLY, {
          field: "userId",
        });
      }
      if (dto.username != null && dto.username !== actor.username) {
        throw new AppError(ErrorCode.USER_UPDATE_SELF_ONLY, {
          field: "username",
        });
      }
    }
    const proxyUser =
      actor.isAdmin &&
      dto.userId != null &&
      Number(dto.userId) !== actor.userId;
    const userId = dto.userId != null ? Number(dto.userId) : actor.userId;
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "userId 必须是正整数",
      });
    }
    const username =
      dto.username != null ? dto.username : proxyUser ? null : actor.username;
    if (!actor.isAdmin && dto.projectId != null) {
      const allowed = this.ownership
        ? await this.ownership.canWriteProject(actor.userId, dto.projectId)
        : false;
      if (!allowed) {
        throw new AppError(ErrorCode.PROJECT_ACCESS_DENIED, {
          projectId: dto.projectId,
        });
      }
    }
    if (!actor.isAdmin && dto.sessionId != null) {
      const owned = this.ownership
        ? await this.ownership.ownsSession(
            actor.userId,
            actor.username,
            dto.sessionId,
          )
        : false;
      if (!owned) {
        throw new AppError(ErrorCode.WORKBENCH_RUN_DRAFT_FORBIDDEN, {
          sessionId: dto.sessionId,
        });
      }
    }
    return {
      ...dto,
      userId,
      username,
      result: undefined,
      baselineMetric: undefined,
      improvement: undefined,
      confirmed: undefined,
    };
  }

  /** 被拦也留痕：审计写失败只 warn，不改变"这次调用被拒"的事实。 */
  private async writeBlockedAudit(dto: CreateActivationDto): Promise<void> {
    try {
      await this.save(dto, "blocked");
    } catch (err: unknown) {
      this.logger.warn(
        `[showback] blocked audit write failed for ${dto.capabilityKey}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private save(
    dto: CreateActivationDto,
    result: ActivationResult,
  ): Promise<CapabilityActivationLog> {
    const digest = parametersDigest(dto.parameters);
    const entity = this.repo.create({
      capabilityKey: dto.capabilityKey,
      capabilityVersion: dto.capabilityVersion ?? null,
      sessionId: dto.sessionId ?? null,
      parametersDigest: digest,
      userId: dto.userId ?? null,
      username: dto.username ?? null,
      imPlatform: dto.imPlatform ?? null,
      imSenderId: dto.imSenderId ?? null,
      projectId: dto.projectId ?? null,
      result,
      baselineMetric: dto.baselineMetric ?? null,
      improvement: dto.improvement ?? null,
      confirmed: dto.confirmed ?? false,
    });
    // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写），不覆盖并发写入的既有状态
    return this.repo.save(entity);
  }

  /** 只读查询：精确过滤 + createdAt 闭区间 + offset 分页（仿 audit 查询范式）。 */
  async query(
    options: ActivationQueryOptions,
  ): Promise<PaginatedEnvelope<CapabilityActivationLog>> {
    assertValidWindow(options.from, options.to);
    // PAGINATION-BOUNDS：DTO 只守 HTTP 入口；本方法接收普通 options
    // interface，内部直调（其它 service / 脚本 / agent 工具）不受
    // class-validator 约束。钳制口径统一在 pagination-bounds.util。
    const page = clampPage(options.page);
    const pageSize = clampPageSize(options.pageSize);
    const where: FindOptionsWhere<CapabilityActivationLog> = {};

    if (options.capabilityKey !== undefined)
      where.capabilityKey = options.capabilityKey;
    if (options.sessionId !== undefined) where.sessionId = options.sessionId;
    if (options.userId !== undefined) where.userId = options.userId;
    if (options.projectId !== undefined) where.projectId = options.projectId;
    if (options.username !== undefined) where.username = options.username;
    if (options.result !== undefined) where.result = options.result;
    // N5 outcome 过滤：业务结果归因状态映射到 confirmed 列（与 result 正交）。
    if (options.outcome !== undefined) {
      where.confirmed = options.outcome === "confirmed";
    }

    if (options.from && options.to) {
      where.createdAt = Between(toDate(options.from), toDate(options.to));
    } else if (options.from) {
      where.createdAt = MoreThanOrEqual(toDate(options.from));
    } else if (options.to) {
      where.createdAt = LessThanOrEqual(toDate(options.to));
    }

    const [list, total] = await this.repo.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return paginate(list, total, page, pageSize);
  }

  /**
   * 只读聚合：SQL GROUP BY，一次按 capabilityKey（count + 三态分布），
   * 一次按 projectId（showback）。时间窗与列表 from/to 同语义。
   */
  async stats(
    options: { from?: string; to?: string } = {},
  ): Promise<ActivationStats> {
    assertValidWindow(options.from, options.to);
    const capQb = this.repo
      .createQueryBuilder("log")
      .select("log.capabilityKey", "capabilityKey")
      .addSelect("COUNT(*)", "count")
      .addSelect("COUNT(*) FILTER (WHERE log.result = 'success')", "success")
      .addSelect("COUNT(*) FILTER (WHERE log.result = 'failure')", "failure")
      .addSelect("COUNT(*) FILTER (WHERE log.result = 'blocked')", "blocked")
      .groupBy("log.capabilityKey")
      .orderBy("count", "DESC");
    this.applyWindow(capQb, options.from, options.to);
    const capRows: Record<string, string | null>[] = await capQb.getRawMany();

    const projQb = this.repo
      .createQueryBuilder("log")
      .select("log.projectId", "projectId")
      .addSelect("COUNT(*)", "count")
      .groupBy("log.projectId")
      .orderBy("count", "DESC");
    this.applyWindow(projQb, options.from, options.to);
    const projRows: Record<string, string | null>[] = await projQb.getRawMany();

    // N20 双口径：同一时间窗内取逐行最小投影（capabilityKey/projectId/result），
    // 复用 meterActivations 计数，避免与 SQL 三态各写一套口径。对账关系：
    // invocations = byCapability.count 合计 = success+failure+blocked；
    // successfulDeliveries = 三态里的 success 合计，failure/blocked 只进 invocations。
    // meterActivations 对非法 result 计 skipped，合法集合与 SQL 三态一致。
    const dualQb = this.repo
      .createQueryBuilder("log")
      .select("log.capabilityKey", "capabilityKey")
      .addSelect("log.projectId", "projectId")
      .addSelect("log.result", "result");
    this.applyWindow(dualQb, options.from, options.to);
    const dualReport = meterActivations(
      (await dualQb.getRawMany()) as RawActivationLog[],
    );

    const byCapability = capRows.map((r) => ({
      capabilityKey: String(r.capabilityKey),
      count: Number(r.count),
      success: Number(r.success ?? 0),
      failure: Number(r.failure ?? 0),
      blocked: Number(r.blocked ?? 0),
    }));
    // 成本线 P1（第 93 轮）：只覆盖顶层 dualBasis 的金额位与理由（企业总账单）。
    // tokenSample / byCapability / byProject 逐字不动，不做任何份额伪分摊。
    // 第 94 轮：顶层金额与激活次数同源——复用 applyWindow 的 toDate 口径，
    // 把 DTO 的 string 时间窗转成 Date 后透传；缺省时保持全局累计。
    const conversion = await this.resolveTopLevelAmount(
      options.from ? toDate(options.from) : undefined,
      options.to ? toDate(options.to) : undefined,
    );

    return {
      total: byCapability.reduce((sum, r) => sum + r.count, 0),
      byCapability,
      byProject: projRows.map((r) => ({
        projectId: r.projectId === null ? null : String(r.projectId),
        count: Number(r.count),
      })),
      dualBasis: {
        basis: dualReport.basis,
        invocations: dualReport.total.invocations,
        successfulDeliveries: dualReport.total.successfulDeliveries,
        skipped: dualReport.total.skipped,
        byCapability: dualReport.byCapability,
        byProject: dualReport.byProject,
        note: dualReport.note,
        tokenSample: dualReport.tokenSample,
        currencyValue: conversion?.currencyValue ?? dualReport.currencyValue,
        priceReason: conversion?.priceReason ?? dualReport.priceReason,
        allocationNote: conversion?.note
          ? `${conversion.note}${ALLOCATION_NOTE}`
          : ALLOCATION_NOTE,
      },
    };
  }

  /**
   * 成本线 P1：顶层金额折算（fail-soft）。返回 null = 不覆盖 dualReport。
   *
   * 口径：只算一个全局金额（企业总账单，非 showback 明细）。每个 provider/model
   * 组独立折成 AmountProjection，按 currency 分组累加；不同币种绝不相加，
   * 顶层取 token 总量（in+out）最大的主币种组，其它币种只在 note 里如实说明。
   * 不变量由 convertToAmount 内的 assertAmountProjectionInvariant 逐组钉死：
   * reason='OK' ⇔ amount 非 null。零样本 / 端口缺席 / 任意一步异常 ⇒ null。
   *
   * 第 94 轮：from/to 为闭区间时间窗（与激活日志 applyWindow 同源）；
   * 两者缺省时覆盖全量历史，与第 93 轮逐字等价。
   */
  private async resolveTopLevelAmount(
    from?: Date,
    to?: Date,
  ): Promise<{
    currencyValue: number | null;
    priceReason: PriceReason;
    note: string | null;
  } | null> {
    if (!this.prices || !this.tokenSamples) return null;
    try {
      const priceMap = toPriceMap(await this.prices.getByPrefix());
      const rows = await this.tokenSamples.selectTokenByProviderModel(from, to);
      // 零样本：不改 dualReport，看板继续诚实标缺（NO_TOKEN_SAMPLE）。
      if (rows.length === 0) return null;

      const byCurrency = new Map<
        string,
        { amount: number; weight: number; groups: number }
      >();
      // 非零 token 的组只要有一组无法计价，顶层总账单就是未知：绝不把可算的
      // 子集求和后冒充 OK（否则缺价目/坏价目的 provider 会被静默漏计）。
      // NO_TOKEN_SAMPLE 只代表该组本身没有 token，不使其它组的金额失真。
      let failureReason: PriceReason | null = null;
      let failedGroups = 0;

      for (const row of rows) {
        const projection = convertToAmount(
          row.in,
          row.out,
          priceMap,
          row.provider,
          row.model,
        );
        // 任何「零样本变 0 元」的回退都在这里立刻转红，由外层 catch 转 fail-soft。
        assertAmountProjectionInvariant(projection);
        if (projection.reason !== "OK") {
          if (projection.reason !== "NO_TOKEN_SAMPLE") {
            failedGroups += 1;
            if (failureReason === null) failureReason = projection.reason;
          }
          continue;
        }
        // OK ⇒ amount/currency 非 null（不变量已钉死），类型收窄断言。
        const amount = projection.amount as number;
        const currency = projection.currency as string;
        const bucket = byCurrency.get(currency) ?? {
          amount: 0,
          weight: 0,
          groups: 0,
        };
        bucket.amount += amount;
        bucket.weight += row.in + row.out;
        bucket.groups += 1;
        byCurrency.set(currency, bucket);
      }

      if (failureReason !== null) {
        return {
          currencyValue: null,
          priceReason: failureReason,
          note: `顶层金额不可得：${failedGroups} 个 provider/model 组缺价目或价目非法，未做部分求和；`,
        };
      }

      if (byCurrency.size > 0) {
        // Map 保序（rows 已按 in+out DESC），权重相等时保留先到的组。
        let primaryCurrency = "";
        let primaryAmount = 0;
        let primaryWeight = -1;
        for (const [currency, bucket] of byCurrency) {
          if (bucket.weight > primaryWeight) {
            primaryCurrency = currency;
            primaryAmount = bucket.amount;
            primaryWeight = bucket.weight;
          }
        }
        const others = [...byCurrency.keys()].filter(
          (currency) => currency !== primaryCurrency,
        );
        const note =
          others.length === 0
            ? null
            : `顶层金额仅含主币种 ${primaryCurrency}（token 样本量最大），其它币种 ${others.join("/")} 未计入，不跨币种相加；`;
        return {
          currencyValue: Number(primaryAmount.toFixed(6)),
          priceReason: "OK",
          note,
        };
      }

      // 有行但全部是零 token：不产出金额，保持 NO_TOKEN_SAMPLE（不是 0 元）。
      return {
        currencyValue: null,
        priceReason: "NO_TOKEN_SAMPLE",
        note: null,
      };
    } catch (err: unknown) {
      this.logger.warn(
        `[showback] 顶层金额折算失败，保持诚实标缺：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  private applyWindow<T>(
    qb: SelectQueryBuilder<T>,
    from?: string,
    to?: string,
  ): void {
    // ALLOW(timestamp-caliber): 本方法打的是 activation_log."createdAt"，该列是显式 timestamptz（information_schema 实测），ISO-8601 串在此是正确写法；naive 列不得这么绑（见 pg-session-timezone.util.ts）。
    if (from) {
      qb.andWhere('log."createdAt" >= :from', {
        from: toDate(from).toISOString(),
      });
    }
    if (to) {
      qb.andWhere('log."createdAt" <= :to', { to: toDate(to).toISOString() });
    }
  }
}
