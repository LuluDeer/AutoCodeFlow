import { Injectable } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { EmployeeResourceLeaseResponseDto } from "./dto/employee-lease.dto";
import { ResourceLeaseMode } from "./entities/resource-lease.entity";
import {
  FencingTokenInput,
  fencingTokensEqual,
  isPgTrue,
  normalizeFencingToken,
  normalizeHolderRunId,
  normalizeLeaseTtlSeconds,
  normalizeResourceKey,
  toIsoString,
  unwrapQueryRows,
} from "./lease.util";

/**
 * 同 resource_key 的事务级 advisory lock（与 `employee-grant.service.ts` 的
 * `EMPLOYEE_ADVISORY_LOCK_SQL` 同款写法）。`hashtext` 把任意长度 key 收成
 * int4，同一 key 恒得同一把锁；hash 碰撞只会让两个无关资源多串行化一次，
 * 不影响正确性。`pg_advisory_xact_lock` 随事务提交/回滚自动释放。
 */
export const RESOURCE_LEASE_ADVISORY_LOCK_SQL =
  "SELECT pg_advisory_xact_lock(hashtext($1)::bigint)";

/** 租约行（raw SQL 的 snake_case 投影；`expired` 由 SQL 的 now() 计算）。 */
interface ResourceLeaseRow {
  id: string;
  resource_key: string;
  holder_run_id: string;
  mode: ResourceLeaseMode;
  fencing_token: string | number;
  expires_at: string | Date;
  created_at: string | Date;
  updated_at: string | Date;
  expired?: boolean | string;
}

const LEASE_COLUMNS = `
  "id", "resource_key", "holder_run_id", "mode", "fencing_token",
  "expires_at", "created_at", "updated_at"
`;

const SELECT_BY_KEY_FOR_UPDATE = `
  SELECT ${LEASE_COLUMNS}, ("expires_at" <= now()) AS "expired"
    FROM "resource_lease"
   WHERE "resource_key" = $1
   FOR UPDATE
`;

const SELECT_BY_ID_FOR_UPDATE = `
  SELECT ${LEASE_COLUMNS}, ("expires_at" <= now()) AS "expired"
    FROM "resource_lease"
   WHERE "id" = $1
   FOR UPDATE
`;

const INSERT_LEASE = `
  INSERT INTO "resource_lease"
    ("resource_key", "holder_run_id", "mode", "fencing_token",
     "expires_at", "created_at", "updated_at")
  VALUES
    ($1, $2, $3, $4, now() + ($5::int * interval '1 second'), now(), now())
  RETURNING ${LEASE_COLUMNS}
`;

const RENEW_LEASE_BY_KEY = `
  UPDATE "resource_lease"
     SET "expires_at" = now() + ($2::int * interval '1 second'),
         "updated_at" = now()
   WHERE "resource_key" = $1
  RETURNING ${LEASE_COLUMNS}
`;

const TAKE_OVER_LEASE = `
  UPDATE "resource_lease"
     SET "holder_run_id" = $2,
         "mode" = $3,
         "fencing_token" = $4,
         "expires_at" = now() + ($5::int * interval '1 second'),
         "updated_at" = now()
   WHERE "resource_key" = $1
  RETURNING ${LEASE_COLUMNS}
`;

const RENEW_LEASE_BY_ID = `
  UPDATE "resource_lease"
     SET "expires_at" = now() + ($2::int * interval '1 second'),
         "updated_at" = now()
   WHERE "id" = $1
  RETURNING ${LEASE_COLUMNS}
`;

const DELETE_LEASE = `DELETE FROM "resource_lease" WHERE "id" = $1`;

/**
 * fencing 计数来源（迁移 234 的 `resource_lease_counter`）。
 *
 * 单语句原子自增：首次 acquire 写 1，之后每次 `+1`；计数行**不随租约删除**
 * 而删除，因此 token 在同一 resource_key 的整个历史内单调（见迁移头注）。
 */
const NEXT_FENCING_TOKEN = `
  INSERT INTO "resource_lease_counter" ("resource_key", "last_token")
  VALUES ($1, 1)
  ON CONFLICT ("resource_key")
  DO UPDATE SET "last_token" = "resource_lease_counter"."last_token" + 1
  RETURNING "last_token"
`;

/**
 * 写入侧 fencing 的**条件更新**：只有「key + token 都对且未过期」才命中。
 *
 * `updated_at = now()` 是这次校验的落点（它不是续租，不延长 expires_at）；
 * 0 行 = 旧 token / 已过期 / 行已被接管 ⇒ 调用方必须收敛为 409
 * `RESOURCE_LEASE_FENCED`，不得只看「我持有过租约」这一事实。
 */
const ASSERT_FENCING_TOKEN = `
  UPDATE "resource_lease"
     SET "updated_at" = now()
   WHERE "resource_key" = $1
     AND "fencing_token" = $2::bigint
     AND "expires_at" > now()
  RETURNING "id"
`;

function toLeaseDto(row: ResourceLeaseRow): EmployeeResourceLeaseResponseDto {
  return {
    id: String(row.id),
    resourceKey: String(row.resource_key),
    holderRunId: String(row.holder_run_id),
    mode: row.mode === "shared" ? "shared" : "exclusive",
    // bigint 在 PG 驱动里是字符串；P2 的 token 递增远小于 2^53，对外收敛成
    // number 便于 JSON/前端消费，服务内比较仍走 BigInt（fencingTokensEqual）。
    fencingToken: Number(row.fencing_token),
    expiresAt: toIsoString(row.expires_at),
  };
}

/**
 * P2-B · 资源租约与 fencing（任务书 §4，契约冻结）。
 *
 * 语义：
 * - `acquire`：事务内 `pg_advisory_xact_lock(hashtext(resourceKey))`；无行 /
 *   已过期 ⇒ 从 counter 取新 token；未过期且 holder 不同 ⇒ 409 CONFLICT
 *   （params 带当前 holder 与到期时间）；未过期且 holder 相同 ⇒ 续租同 token。
 * - `renew`：token 不匹配或已过期 ⇒ 409 FENCED；行不存在 ⇒ 404 NOT_FOUND。
 * - `release`：token 不匹配 ⇒ 409 FENCED；成功删除；行已不存在 ⇒ 幂等成功。
 * - `assertFencingToken` / `runFencedWrite`：写面的条件更新辅助——token 必须
 *   进 SQL 条件，旧 token 0 行 ⇒ 409 FENCED。
 */
@Injectable()
export class EmployeeLeaseService {
  constructor(private readonly dataSource: DataSource) {}

  /** 获取或续租一个资源的独占租约（任务书 §4 acquire）。 */
  async acquire(
    resourceKey: string,
    holderRunId: string,
    ttlSeconds?: number,
    mode?: ResourceLeaseMode,
  ): Promise<EmployeeResourceLeaseResponseDto> {
    const key = this.requireResourceKey(resourceKey);
    const holder = this.requireHolderRunId(holderRunId);
    const ttl = this.requireTtl(ttlSeconds);
    const leaseMode = this.requireMode(mode);

    return this.dataSource.transaction(async (manager) => {
      await manager.query(RESOURCE_LEASE_ADVISORY_LOCK_SQL, [key]);
      const existing = unwrapQueryRows<ResourceLeaseRow>(
        await manager.query(SELECT_BY_KEY_FOR_UPDATE, [key]),
      )[0];

      if (!existing) {
        const token = await this.nextFencingToken(manager, key);
        const inserted = unwrapQueryRows<ResourceLeaseRow>(
          await manager.query(INSERT_LEASE, [
            key,
            holder,
            leaseMode,
            token,
            ttl,
          ]),
        )[0];
        return toLeaseDto(inserted);
      }

      // 过期行（无论 holder 是否相同）按契约取**新 token** 接管：旧 token
      // 必须立刻失效，否则过期后同一 holder 的续租会让旧写入继续有效。
      if (isPgTrue(existing.expired)) {
        const token = await this.nextFencingToken(manager, key);
        const taken = unwrapQueryRows<ResourceLeaseRow>(
          await manager.query(TAKE_OVER_LEASE, [
            key,
            holder,
            leaseMode,
            token,
            ttl,
          ]),
        )[0];
        return toLeaseDto(taken);
      }

      if (existing.holder_run_id !== holder) {
        throw new AppError("RESOURCE_LEASE_CONFLICT", {
          resourceKey: key,
          holderRunId: existing.holder_run_id,
          expiresAt: toIsoString(existing.expires_at),
        });
      }

      // 未过期且同一 holder：续租并返回**同一 token**。
      const renewed = unwrapQueryRows<ResourceLeaseRow>(
        await manager.query(RENEW_LEASE_BY_KEY, [key, ttl]),
      )[0];
      return toLeaseDto(renewed);
    });
  }

  /** 续租（按 leaseId + token）。token 不匹配/已过期 ⇒ 409 FENCED。 */
  async renew(
    leaseId: string,
    fencingToken: FencingTokenInput,
    ttlSeconds?: number,
  ): Promise<EmployeeResourceLeaseResponseDto> {
    const token = this.requireFencingToken(fencingToken);
    const ttl = this.requireTtl(ttlSeconds);

    return this.dataSource.transaction(async (manager) => {
      const existing = unwrapQueryRows<ResourceLeaseRow>(
        await manager.query(SELECT_BY_ID_FOR_UPDATE, [leaseId]),
      )[0];
      if (!existing) {
        throw new AppError("RESOURCE_LEASE_NOT_FOUND", { leaseId });
      }
      if (
        isPgTrue(existing.expired) ||
        !fencingTokensEqual(existing.fencing_token, token)
      ) {
        throw new AppError("RESOURCE_LEASE_FENCED", {
          leaseId,
          resourceKey: existing.resource_key,
        });
      }
      const renewed = unwrapQueryRows<ResourceLeaseRow>(
        await manager.query(RENEW_LEASE_BY_ID, [leaseId, ttl]),
      )[0];
      return toLeaseDto(renewed);
    });
  }

  /**
   * 释放租约。成功删除；token 不匹配 ⇒ 409 FENCED；行已不存在 ⇒ 幂等成功
   * （重复释放返回 204，任务书 §4）。
   */
  async release(
    leaseId: string,
    fencingToken: FencingTokenInput,
  ): Promise<void> {
    const token = this.requireFencingToken(fencingToken);

    await this.dataSource.transaction(async (manager) => {
      const existing = unwrapQueryRows<ResourceLeaseRow>(
        await manager.query(SELECT_BY_ID_FOR_UPDATE, [leaseId]),
      )[0];
      if (!existing) return;
      if (!fencingTokensEqual(existing.fencing_token, token)) {
        throw new AppError("RESOURCE_LEASE_FENCED", {
          leaseId,
          resourceKey: existing.resource_key,
        });
      }
      await manager.query(DELETE_LEASE, [leaseId]);
    });
  }

  /**
   * 写面 fencing 校验（条件更新）：`WHERE resource_key = $1 AND
   * fencing_token = $2 AND expires_at > now()`，0 行 ⇒ 409 FENCED。
   *
   * 调用方应在自己的写事务内先调它（或直接用 `runFencedWrite`），再把同一
   * token 带进业务 UPDATE 的条件；只「记得自己持有租约」不算数。
   */
  async assertFencingToken(
    resourceKey: string,
    fencingToken: FencingTokenInput,
    manager?: EntityManager,
  ): Promise<void> {
    const key = this.requireResourceKey(resourceKey);
    const token = this.requireFencingToken(fencingToken);
    const runner = manager ?? this.dataSource.manager;
    const rows = unwrapQueryRows<{ id: string }>(
      await runner.query(ASSERT_FENCING_TOKEN, [key, token]),
    );
    if (rows.length === 0) {
      throw new AppError("RESOURCE_LEASE_FENCED", {
        resourceKey: key,
        fencingToken: token,
      });
    }
  }

  /**
   * 写面辅助：同一事务内先拿 advisory lock、再做 fencing 条件校验，最后执行
   * 业务写。业务 SQL 仍须自己把 `fencing_token = :token` 带进 WHERE——本方法
   * 只保证「校验与业务写同事务、旧 token 在进入业务写前就 409」。
   */
  async runFencedWrite<T>(
    resourceKey: string,
    fencingToken: FencingTokenInput,
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    const key = this.requireResourceKey(resourceKey);
    const token = this.requireFencingToken(fencingToken);
    return this.dataSource.transaction(async (manager) => {
      await manager.query(RESOURCE_LEASE_ADVISORY_LOCK_SQL, [key]);
      await this.assertFencingToken(key, token, manager);
      return work(manager);
    });
  }

  private async nextFencingToken(
    manager: EntityManager,
    resourceKey: string,
  ): Promise<string> {
    const rows = unwrapQueryRows<{ last_token: string | number }>(
      await manager.query(NEXT_FENCING_TOKEN, [resourceKey]),
    );
    const token = normalizeFencingToken(rows[0]?.last_token);
    if (!token) {
      throw new Error(
        `resource_lease_counter 未返回合法 token（resourceKey=${resourceKey}）`,
      );
    }
    return token;
  }

  private requireResourceKey(raw: unknown): string {
    const key = normalizeResourceKey(raw);
    if (!key) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "resourceKey 必须是 1–255 字符的非空字符串",
      });
    }
    return key;
  }

  private requireHolderRunId(raw: unknown): string {
    const holder = normalizeHolderRunId(raw);
    if (!holder) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "holderRunId 必须是 1–128 字符的非空字符串",
      });
    }
    return holder;
  }

  private requireTtl(raw: unknown): number {
    const ttl = normalizeLeaseTtlSeconds(raw);
    if (ttl === null) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "ttlSeconds 需为 1–86400 的整数（秒）",
      });
    }
    return ttl;
  }

  private requireFencingToken(raw: unknown): string {
    const token = normalizeFencingToken(raw);
    if (!token) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "fencingToken 必须是正整数",
      });
    }
    return token;
  }

  private requireMode(raw: unknown): ResourceLeaseMode {
    if (raw === undefined || raw === null) return "exclusive";
    if (raw === "shared" || raw === "exclusive") return raw;
    throw new AppError("VALIDATION_FAILED", {
      detail: "mode 只能是 shared / exclusive",
    });
  }
}
