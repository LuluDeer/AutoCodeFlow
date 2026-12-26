import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService } from "../audit/audit.service";
import { SystemConfigService } from "../config/config.service";
import { PairLoopGuard } from "./entities/pair-loop-guard.entity";
import {
  isValidLoopGuardConfig,
  parseStoredLoopGuardConfig,
  validateLoopGuardConfigInput,
} from "./loop-guard.config";
import {
  LOOP_GUARD_AUDIT_ACTION,
  LOOP_GUARD_CHAIN_MAX_TURNS,
  LOOP_GUARD_CONFIG_KEY,
  LOOP_GUARD_DEFAULT_CONFIG,
  LOOP_GUARD_SCOPES,
  type LoopGuardCheckAndHitInput,
  type LoopGuardConfig,
  type LoopGuardDecision,
  type LoopGuardScope,
  type LoopGuardSuppressReason,
  type LoopGuardViolationItem,
  type LoopGuardViolationList,
} from "./loop-guard.constants";
import { loopGuardError } from "./loop-guard.errors";
import {
  canonicalLoopGuardPairKey,
  hashLoopGuardPairKey,
  loopGuardDelegationChainPair,
} from "./loop-guard.util";

/**
 * W17-3：A2A / 个人自动化回环防护（pair loop guard）。
 *
 * `checkAndHit` 把「计数 +1 / 窗口重置 / 冷却判定」压进**一条 SQL**：
 * INSERT ... ON CONFLICT ("pairKey","scope") DO UPDATE ... WHERE 冷却未生效
 * RETURNING，命中冷却期则由同一语句的 UNION 分支返回 cooldown 判定。
 * 没有「先 SELECT 再 UPDATE」的竞态窗口：并发 hit 由 PostgreSQL 的行锁
 * 串行化，窗口计数不会丢。
 *
 * 语义（与 W17-3 契约同口径）：
 *  - 无行 / 窗口过期 → 计数置 1，allowed=true；
 *  - 窗口内计数 +1；若新计数 > maxTurns → cooldownUntil = now + cooldownMs，
 *    allowed=false, reason="window"（首次超限的这次算 window）；
 *  - 冷却期内（cooldownUntil > now）→ allowed=false, reason="cooldown"；
 *  - 冷却到期 → 视为新窗口（计数 1）。
 *
 * 拒绝时写 audit `loop_guard.suppressed`：detail 只记
 * `{ scope, pairKeyHash, reason, at }`（pairKey 的 sha256，不记 sender/receiver 原文）。
 */
@Injectable()
export class LoopGuardService {
  private readonly logger = new Logger(LoopGuardService.name);

  constructor(
    @InjectRepository(PairLoopGuard)
    private readonly guards: Repository<PairLoopGuard>,
    @Optional()
    private readonly config: SystemConfigService | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * 单条 SQL 的原子 check-and-hit：
   *  1) INSERT 首次命中（windowCount=1）；
   *  2) ON CONFLICT DO UPDATE 走无 WHERE 的 CASE：冷却中（cooldownUntil > now）
   *     → windowCount 置 0（标记「刚超限的 window 判定」与冷却中可区分）并保留
   *     cooldownUntil；冷却到期或窗口过期 → 重置 windowCount=1 / windowStartedAt=now；
   *     窗口内 → windowCount+1；新计数 > maxTurns → 置 cooldownUntil=now+cooldownMs。
   *  RETURNING 的 decision：windowCount > maxTurns → 'window'（本次刚超限）；
   *  否则 cooldownUntil > now → 'cooldown'；其余 'allowed'。所有路径同语句一行返回，
   *  不依赖 UNION 回读（并发快照看不到别的连接刚插入的行 → 会返回 0 行）。
   */
  private static readonly CHECK_AND_HIT_SQL = `
    WITH hit AS (
      INSERT INTO "pair_loop_guards" AS g (
        "id", "pairKey", "scope", "windowCount", "windowStartedAt",
        "cooldownUntil", "createdAt", "updatedAt"
      )
      VALUES (
        gen_random_uuid(), $1, $2, 1,
        statement_timestamp(), NULL, statement_timestamp(), statement_timestamp()
      )
      ON CONFLICT ("pairKey", "scope") DO UPDATE SET
        "windowCount" = CASE
          WHEN g."cooldownUntil" IS NOT NULL AND g."cooldownUntil" > statement_timestamp() THEN 0
          WHEN g."cooldownUntil" IS NOT NULL THEN 1
          WHEN g."windowStartedAt" + ($3::double precision * interval '1 millisecond') <= statement_timestamp() THEN 1
          ELSE g."windowCount" + 1
        END,
        "windowStartedAt" = CASE
          WHEN g."cooldownUntil" IS NOT NULL AND g."cooldownUntil" > statement_timestamp() THEN g."windowStartedAt"
          WHEN g."cooldownUntil" IS NOT NULL THEN statement_timestamp()
          WHEN g."windowStartedAt" + ($3::double precision * interval '1 millisecond') <= statement_timestamp() THEN statement_timestamp()
          ELSE g."windowStartedAt"
        END,
        "cooldownUntil" = CASE
          WHEN g."cooldownUntil" IS NOT NULL AND g."cooldownUntil" > statement_timestamp() THEN g."cooldownUntil"
          WHEN g."cooldownUntil" IS NOT NULL THEN NULL
          WHEN g."windowStartedAt" + ($3::double precision * interval '1 millisecond') <= statement_timestamp() THEN NULL
          WHEN g."windowCount" + 1 > $4::int THEN statement_timestamp() + ($5::double precision * interval '1 millisecond')
          ELSE NULL
        END,
        "updatedAt" = statement_timestamp()
      RETURNING g."windowCount", g."cooldownUntil"
    )
    SELECT
      "windowCount",
      "cooldownUntil",
      CASE
        WHEN "windowCount" > $4::int THEN 'window'
        WHEN "cooldownUntil" IS NOT NULL AND "cooldownUntil" > statement_timestamp() THEN 'cooldown'
        ELSE 'allowed'
      END AS "decision"
    FROM hit
  `;

  /**
   * 链路闸门的原子计数：**没有窗口重置、没有冷却**，只有单调递增的计数。
   *
   * 为什么单独一条 SQL 而不是复用 `CHECK_AND_HIT_SQL`：那条的 CASE 会在窗口过期
   * 或冷却到期时把计数重置成 1——正是"速率判据"。链路判据要求"同一
   * `(chainRootId, fromEmployeeId)` 第 2 次即拦，**与时间无关**"，等一小时再来也
   * 必须拦，所以计数只能涨不能清。`ON CONFLICT DO UPDATE` 让"判定 + 计数"仍是
   * 一条语句，并发 hit 由 PostgreSQL 行锁串行化，不会丢计数也不会双放行。
   *
   * pairKey 与窗口计数共用一张表但键空间不重叠：链路键是
   * `delegation:[chain, from]`，窗口键是 `delegation:[sender, receiver]`——同一
   * scope 下两行互不影响。
   */
  private static readonly CHAIN_HIT_SQL = `
    WITH hit AS (
      INSERT INTO "pair_loop_guards" AS g (
        "id", "pairKey", "scope", "windowCount", "windowStartedAt",
        "cooldownUntil", "createdAt", "updatedAt"
      )
      VALUES (
        gen_random_uuid(), $1, $2, 1,
        statement_timestamp(), NULL, statement_timestamp(), statement_timestamp()
      )
      ON CONFLICT ("pairKey", "scope") DO UPDATE SET
        "windowCount" = g."windowCount" + 1,
        "updatedAt" = statement_timestamp()
      RETURNING g."windowCount"
    )
    SELECT
      "windowCount",
      CASE
        WHEN "windowCount" > $3::int THEN 'chain'
        ELSE 'allowed'
      END AS "decision"
    FROM hit
  `;

  /** 读配置：system_config 的 loop_guard.config（缺省 windowMs=60s / maxTurns=6 / cooldownMs=300s）。 */
  async getConfig(): Promise<LoopGuardConfig> {
    if (!this.config) return { ...LOOP_GUARD_DEFAULT_CONFIG };
    try {
      const row = await this.config.findOne(LOOP_GUARD_CONFIG_KEY);
      return parseStoredLoopGuardConfig(row?.value);
    } catch (err: unknown) {
      if (
        err instanceof AppError &&
        (err.errorCode as string) === "CONFIG_ITEM_NOT_FOUND"
      ) {
        return { ...LOOP_GUARD_DEFAULT_CONFIG };
      }
      this.logger.warn(
        `loop guard config read failed, use defaults: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { ...LOOP_GUARD_DEFAULT_CONFIG };
    }
  }

  /** 更新配置（整包写 system_config）；非法值抛 LOOP_GUARD_INVALID_CONFIG(400)。 */
  async updateConfig(input: unknown): Promise<LoopGuardConfig> {
    const checked = validateLoopGuardConfigInput(input);
    if (!checked.ok) {
      throw loopGuardError("LOOP_GUARD_INVALID_CONFIG", {
        detail: checked.detail ?? "invalid config",
      });
    }
    if (!this.config) {
      throw new Error(
        "LoopGuardService 缺少 SystemConfigService，无法保存回环防护配置",
      );
    }
    await this.config.upsert({
      key: LOOP_GUARD_CONFIG_KEY,
      value: JSON.stringify(checked.config),
      description: "W17-3 pair loop guard (windowMs/maxTurns/cooldownMs)",
      valueType: "json",
    });
    return checked.config;
  }

  /** 回环防护检查 + 计数（单条 SQL，原子）。 */
  async checkAndHit(
    input: LoopGuardCheckAndHitInput,
  ): Promise<LoopGuardDecision> {
    if (!LOOP_GUARD_SCOPES.includes(input.scope)) {
      throw loopGuardError("LOOP_GUARD_INVALID_CONFIG", {
        detail: "scope must be one of a2a, automation, delegation",
      });
    }
    if (!input.sender || !input.receiver) {
      throw loopGuardError("LOOP_GUARD_INVALID_CONFIG", {
        detail: "sender and receiver are required",
      });
    }
    if (
      !isValidLoopGuardConfig({
        windowMs: input.windowMs,
        maxTurns: input.maxTurns,
        cooldownMs: input.cooldownMs,
      })
    ) {
      throw loopGuardError("LOOP_GUARD_INVALID_CONFIG", {
        detail: "windowMs / maxTurns / cooldownMs out of range",
      });
    }

    // ── 第一道：链路闸门（与时间无关）──────────────────────────────────
    // 先于窗口计数：链路不成立时不该先去消耗窗口配额，否则一条注定被拒的委派
    // 会把"其实从未发生的窗口超限"记进账本。
    const chainRootId = this.resolveChainRootId(input);
    if (chainRootId) {
      const chainPair = loopGuardDelegationChainPair(chainRootId, input.sender);
      const chainPairKey = canonicalLoopGuardPairKey(
        "delegation",
        chainPair.sender,
        chainPair.receiver,
      );
      const chainRaw = (await this.guards.query(
        LoopGuardService.CHAIN_HIT_SQL,
        [chainPairKey, "delegation", LOOP_GUARD_CHAIN_MAX_TURNS],
      )) as unknown;
      const chainDecision = LoopGuardService.pickDecision(chainRaw);
      if (chainDecision === "chain") {
        await this.recordSuppressed(
          "delegation",
          hashLoopGuardPairKey(chainPairKey),
          "chain",
        );
        return { allowed: false, reason: "chain" };
      }
      if (chainDecision !== "allowed") {
        throw new Error(
          `回环防护链路闸门返回未知判定：${String(chainDecision)}`,
        );
      }
    }

    // ── 第二道：原窗口计数 / 冷却（速率判据，保持 W17-3 语义不变）──────
    const pairKey = canonicalLoopGuardPairKey(
      input.scope,
      input.sender,
      input.receiver,
    );
    const pairKeyHash = hashLoopGuardPairKey(pairKey);
    const raw = (await this.guards.query(LoopGuardService.CHECK_AND_HIT_SQL, [
      pairKey,
      input.scope,
      input.windowMs,
      input.maxTurns,
      input.cooldownMs,
    ])) as unknown;
    const decision = LoopGuardService.pickDecision(raw);

    if (decision === "allowed") return { allowed: true };
    if (decision === "cooldown" || decision === "window") {
      await this.recordSuppressed(input.scope, pairKeyHash, decision);
      return { allowed: false, reason: decision };
    }
    throw new Error(`回环防护 checkAndHit 返回未知判定：${String(decision)}`);
  }

  /**
   * 从 CTE SELECT 的结果里取 `decision`。
   *
   * pg 驱动对 CTE SELECT 返回 rows 数组；个别 TypeORM 版本会包一层 `[rows, count]`。
   * 两处 SQL（窗口 / 链路）共用这一份解包逻辑：写两遍迟早只改一处。
   */
  private static pickDecision(raw: unknown): string | undefined {
    const rows = Array.isArray(raw) && Array.isArray(raw[0]) ? raw[0] : raw;
    if (!Array.isArray(rows)) return undefined;
    return (rows[0] as { decision?: string } | undefined)?.decision;
  }

  /**
   * `chainRootId` 入参归一：只有 `scope = "delegation"` 认它。
   *
   * 别的 scope 传了 chainRootId 属配置错，**fail-closed 抛错而不是静默忽略**：
   * 静默忽略会让人以为链路闸门生效了，而实际只有速率判据在跑——正是这次要修的
   * 「判据是速率不是链路」的隐蔽版本。
   */
  private resolveChainRootId(input: LoopGuardCheckAndHitInput): string | null {
    const raw = input.chainRootId;
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (trimmed === "") return null;
    if (input.scope !== "delegation") {
      throw loopGuardError("LOOP_GUARD_INVALID_CONFIG", {
        detail: "chainRootId is only supported for scope=delegation",
      });
    }
    return trimmed;
  }

  /** 读审计的 loop_guard.suppressed 命中记录（按时间倒序分页）。 */
  async listViolations(
    query: { page?: number; pageSize?: number } = {},
  ): Promise<LoopGuardViolationList> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    if (!this.audit) {
      return { items: [], total: 0, page, pageSize, totalPages: 0 };
    }
    const result = await this.audit.findAll({
      action: LOOP_GUARD_AUDIT_ACTION,
      page,
      pageSize,
    });
    const items: LoopGuardViolationItem[] = result.data.map((row) => {
      const detail = (row.detail ?? {}) as Record<string, unknown>;
      const reason: LoopGuardSuppressReason | null =
        detail.reason === "cooldown" ||
        detail.reason === "window" ||
        detail.reason === "chain"
          ? detail.reason
          : null;
      return {
        id: row.id,
        scope: typeof detail.scope === "string" ? detail.scope : "",
        pairKeyHash:
          typeof detail.pairKeyHash === "string"
            ? detail.pairKeyHash
            : (row.resourceId ?? ""),
        reason,
        at:
          typeof detail.at === "string"
            ? detail.at
            : row.createdAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
        userId: row.userId ?? null,
        username: row.username ?? null,
      };
    });
    return {
      items,
      total: result.total,
      page,
      pageSize,
      totalPages: Math.ceil(result.total / pageSize),
    };
  }

  /** 命中拒绝时写审计（fail-open：审计失败不改判定、不阻断主链）。 */
  private async recordSuppressed(
    scope: LoopGuardScope,
    pairKeyHash: string,
    reason: LoopGuardSuppressReason,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action: LOOP_GUARD_AUDIT_ACTION,
        resource: "loop_guard",
        resourceId: pairKeyHash,
        detail: {
          scope,
          pairKeyHash,
          reason,
          at: new Date().toISOString(),
        },
        result: "failure",
      });
    } catch (err: unknown) {
      this.logger.warn(
        `loop guard audit write failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
