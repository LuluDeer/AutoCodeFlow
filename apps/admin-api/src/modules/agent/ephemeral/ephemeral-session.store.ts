import { randomBytes } from "crypto";
import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";

import {
  EPHEMERAL_DEFAULT_SWEEP_INTERVAL_MS,
  EPHEMERAL_DEFAULT_TTL_MINUTES,
  EPHEMERAL_HARD_MAX_LIFETIME_MS,
  EPHEMERAL_MAX_CONCURRENT_SESSIONS,
  EPHEMERAL_MAX_SESSIONS_PER_USER,
  EPHEMERAL_MAX_TTL_MINUTES,
  EPHEMERAL_MAX_TURNS_PER_SESSION,
  EPHEMERAL_MIN_TTL_MINUTES,
  EPHEMERAL_STORE_OPTIONS,
  EPHEMERAL_TOKEN_PREFIX,
  isValidEphemeralToken,
  type AppendEphemeralTurnInput,
  type CreateEphemeralStoreInput,
  type EphemeralAuditMetadata,
  type EphemeralSessionRecord,
  type EphemeralSessionStoreOptions,
  type EphemeralStoreDiagnosticStats,
  type EphemeralTurnRecord,
} from "./ephemeral-session.types";

/**
 * 进程内有界环形 TTL 无痕会话存储。
 *
 * 关键不变量：
 *  - **零持久化**：所有数据仅保存在进程内存 `Map` 中，绝不触碰数据库或磁盘；
 *  - **有界容量**：默认最多 500 个并发无痕会话；满容前先执行确定性过期清扫，
 *    仍满时按最近最少活跃顺序（Ring LRU）逐出并零化最旧条目；
 *  - **双重过期闸**：空闲滑动 TTL（默认 30 分钟，范围 5..120 分钟）叠加创建时刻起
 *    2 小时硬上限，防止无限续期；
 *  - **内存零化**：显式擦除、过期清扫、满容逐出以及 `OnModuleDestroy` 均立即覆写清空
 *    所有轮次正文并断开引用。
 */
@Injectable()
export class EphemeralSessionStore implements OnModuleInit, OnModuleDestroy {
  private readonly sessions = new Map<string, EphemeralSessionRecord>();

  private readonly maxSessions: number;
  private readonly maxSessionsPerUser: number;
  private readonly defaultTtlMinutes: number;
  private readonly minTtlMinutes: number;
  private readonly maxTtlMinutes: number;
  private readonly hardMaxLifetimeMs: number;
  private readonly maxTurnsPerSession: number;
  private readonly sweepIntervalMs: number;
  private readonly nowFn: () => number;

  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private evictedCount = 0;
  private expiredSweepCount = 0;
  private wipedCount = 0;

  constructor(
    @Optional()
    @Inject(EPHEMERAL_STORE_OPTIONS)
    options?: EphemeralSessionStoreOptions,
  ) {
    this.maxSessions = positiveInt(
      options?.maxSessions,
      EPHEMERAL_MAX_CONCURRENT_SESSIONS,
    );
    this.maxSessionsPerUser = positiveInt(
      options?.maxSessionsPerUser,
      EPHEMERAL_MAX_SESSIONS_PER_USER,
    );
    this.minTtlMinutes = positiveInt(
      options?.minTtlMinutes,
      EPHEMERAL_MIN_TTL_MINUTES,
    );
    this.maxTtlMinutes = Math.max(
      this.minTtlMinutes,
      positiveInt(options?.maxTtlMinutes, EPHEMERAL_MAX_TTL_MINUTES),
    );
    this.defaultTtlMinutes = clampInt(
      options?.defaultTtlMinutes ?? EPHEMERAL_DEFAULT_TTL_MINUTES,
      this.minTtlMinutes,
      this.maxTtlMinutes,
    );
    this.hardMaxLifetimeMs = positiveInt(
      options?.hardMaxLifetimeMs,
      EPHEMERAL_HARD_MAX_LIFETIME_MS,
    );
    this.maxTurnsPerSession = positiveInt(
      options?.maxTurnsPerSession,
      EPHEMERAL_MAX_TURNS_PER_SESSION,
    );
    this.sweepIntervalMs =
      options?.sweepIntervalMs !== undefined
        ? Math.max(0, Math.floor(options.sweepIntervalMs))
        : EPHEMERAL_DEFAULT_SWEEP_INTERVAL_MS;
    this.nowFn = options?.now ?? (() => Date.now());
  }

  onModuleInit(): void {
    if (this.sweepIntervalMs <= 0 || this.sweepTimer !== null) return;
    this.sweepTimer = setInterval(() => {
      this.sweepExpired();
    }, this.sweepIntervalMs);
    this.sweepTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.sweepTimer !== null) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    this.clearAll();
  }

  now(): number {
    return this.nowFn();
  }

  size(): number {
    return this.sessions.size;
  }

  getDefaultTtlMinutes(): number {
    return this.defaultTtlMinutes;
  }

  getMinTtlMinutes(): number {
    return this.minTtlMinutes;
  }

  getMaxTtlMinutes(): number {
    return this.maxTtlMinutes;
  }

  getMaxTurnsPerSession(): number {
    return this.maxTurnsPerSession;
  }

  getMaxSessionsPerUser(): number {
    return this.maxSessionsPerUser;
  }

  /**
   * 创建新的无痕会话记录。
   * 写入前先确定性清扫全部已过期记录并校验单用户并发上限；若全局仍达容量上限，
   * 按环形 LRU 策略逐出并零化最久未活跃的空闲会话（跳过 `inFlight` / `promoting` 会话）。
   */
  create(input: CreateEphemeralStoreInput): EphemeralSessionRecord {
    const nowMs = this.nowFn();
    this.sweepExpired(nowMs);

    let ownerCount = 0;
    for (const existing of this.sessions.values()) {
      if (existing.ownerUserId === input.ownerUserId) {
        ownerCount += 1;
      }
    }
    if (ownerCount >= this.maxSessionsPerUser) {
      throw new HttpException(
        `单用户最多同时持有 ${this.maxSessionsPerUser} 个无痕会话，请先擦除或转正现有会话`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    while (this.sessions.size >= this.maxSessions) {
      const oldestKey = this.findOldestEvictableKey();
      if (oldestKey === undefined) {
        throw new HttpException(
          "当前活跃无痕会话已满且均在处理中，请稍后重试",
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      const oldest = this.sessions.get(oldestKey);
      this.sessions.delete(oldestKey);
      if (oldest) {
        zeroizeSessionRecord(oldest);
        this.evictedCount += 1;
      }
    }

    const token = this.generateUniqueToken();
    const ttlMinutes = clampInt(
      input.ttlMinutes,
      this.minTtlMinutes,
      this.maxTtlMinutes,
    );
    const idleTtlMs = ttlMinutes * 60_000;
    const hardExpiresAtMs = nowMs + this.hardMaxLifetimeMs;
    const expiresAtMs = Math.min(nowMs + idleTtlMs, hardExpiresAtMs);

    const record: EphemeralSessionRecord = {
      token,
      ownerUserId: input.ownerUserId,
      ownerUsername: input.ownerUsername,
      title: input.title,
      titleWasExplicit: input.titleWasExplicit,
      employeeId: input.employeeId,
      modelRef: input.modelRef,
      ttlMinutes,
      createdAtMs: nowMs,
      lastActivityAtMs: nowMs,
      expiresAtMs,
      hardExpiresAtMs,
      turns: [],
      totalChars: 0,
      zeroPersistence: true,
      memoryExtractionDisabled: true,
      inFlight: false,
      promoting: false,
      wiped: false,
    };

    this.sessions.set(token, record);
    return record;
  }

  /**
   * 按令牌查找存活会话；若已过期或已标记擦除则立即零化并移除，返回 `null`。
   */
  getLive(token: string, nowMs?: number): EphemeralSessionRecord | null {
    if (!isValidEphemeralToken(token)) return null;
    const record = this.sessions.get(token);
    if (!record) return null;

    const current = nowMs ?? this.nowFn();
    if (isRecordExpired(record, current)) {
      this.sessions.delete(token);
      zeroizeSessionRecord(record);
      this.expiredSweepCount += 1;
      return null;
    }
    return record;
  }

  /**
   * 校验引用对应的会话记录当前仍存活且仍在存储中（用于防止异步 LLM 期间被 wipe 后复活）。
   */
  isLiveRecord(record: EphemeralSessionRecord, nowMs?: number): boolean {
    if (record.wiped) return false;
    if (this.sessions.get(record.token) !== record) return false;
    const current = nowMs ?? this.nowFn();
    if (isRecordExpired(record, current)) {
      this.sessions.delete(record.token);
      zeroizeSessionRecord(record);
      this.expiredSweepCount += 1;
      return false;
    }
    return true;
  }

  /**
   * 向存活无痕会话追加一条内存消息。
   */
  appendTurn(
    record: EphemeralSessionRecord,
    input: AppendEphemeralTurnInput,
  ): EphemeralTurnRecord {
    const current = input.nowMs ?? this.nowFn();
    if (!this.isLiveRecord(record, current)) {
      throw new Error("EPHEMERAL_RECORD_NOT_LIVE");
    }
    if (record.turns.length >= this.maxTurnsPerSession) {
      throw new Error("EPHEMERAL_MAX_TURNS_REACHED");
    }

    const turn: EphemeralTurnRecord = {
      seq: record.turns.length + 1,
      role: input.role,
      content: input.content,
      createdAt: new Date(current).toISOString(),
      provider: input.provider ?? null,
      model: input.model ?? null,
      tokensIn: nonNegativeInt(input.tokensIn),
      tokensOut: nonNegativeInt(input.tokensOut),
      latencyMs: nonNegativeInt(input.latencyMs),
    };

    record.turns.push(turn);
    record.totalChars += turn.content.length;
    return turn;
  }

  /**
   * 在模型调用失败时回滚刚刚追加的末尾消息，并同步零化该条消息内容。
   */
  rollbackLastTurn(
    record: EphemeralSessionRecord,
    expectedSeq: number,
  ): boolean {
    if (record.wiped || this.sessions.get(record.token) !== record) {
      return false;
    }
    const last = record.turns[record.turns.length - 1];
    if (!last || last.seq !== expectedSeq) return false;

    record.turns.pop();
    record.totalChars = Math.max(0, record.totalChars - last.content.length);
    zeroizeTurn(last);
    return true;
  }

  /**
   * 活跃续期：按空闲 TTL 顺延过期时间，但严格不超过创建起 2 小时硬上限，
   * 并将其移至环形 Map 尾部以维护 LRU 逐出序。
   */
  extendTtl(record: EphemeralSessionRecord, nowMs?: number): number {
    const current = nowMs ?? this.nowFn();
    if (!this.isLiveRecord(record, current)) {
      return record.expiresAtMs;
    }
    record.lastActivityAtMs = current;
    record.expiresAtMs = Math.min(
      current + record.ttlMinutes * 60_000,
      record.hardExpiresAtMs,
    );
    // 重新插入以维持 Map 尾部最新活跃序（O(1)）
    this.sessions.delete(record.token);
    this.sessions.set(record.token, record);
    return record.expiresAtMs;
  }

  /**
   * 立即零化并删除指定无痕会话，返回擦除前的纯元数据快照供审计记录。
   */
  wipe(token: string): EphemeralAuditMetadata | null {
    if (!isValidEphemeralToken(token)) return null;
    const record = this.sessions.get(token);
    if (!record) return null;

    const meta: EphemeralAuditMetadata = {
      userId: record.ownerUserId,
      modelRef: record.modelRef,
      turnCount: record.turns.length,
      totalChars: record.totalChars,
    };

    this.sessions.delete(token);
    zeroizeSessionRecord(record);
    this.wipedCount += 1;
    return meta;
  }

  /**
   * 确定性清扫所有已到空闲 TTL 或硬上限的无痕会话并零化其内存。
   */
  sweepExpired(nowMs?: number): number {
    const current = nowMs ?? this.nowFn();
    let swept = 0;

    for (const [token, record] of Array.from(this.sessions.entries())) {
      if (isRecordExpired(record, current)) {
        this.sessions.delete(token);
        zeroizeSessionRecord(record);
        swept += 1;
        this.expiredSweepCount += 1;
      }
    }

    return swept;
  }

  /**
   * 清空并零化存储内全部无痕会话（用于停机销毁或测试复位）。
   */
  clearAll(): number {
    const count = this.sessions.size;
    for (const record of this.sessions.values()) {
      zeroizeSessionRecord(record);
    }
    this.sessions.clear();
    return count;
  }

  /**
   * 返回仅含数量级统计的诊断快照（绝不含任何正文或令牌）。
   */
  getDiagnosticStats(): EphemeralStoreDiagnosticStats {
    this.sweepExpired();
    let totalTurnsInMemory = 0;
    for (const record of this.sessions.values()) {
      totalTurnsInMemory += record.turns.length;
    }
    return {
      activeSessions: this.sessions.size,
      maxSessions: this.maxSessions,
      totalTurnsInMemory,
      evictedCount: this.evictedCount,
      expiredSweepCount: this.expiredSweepCount,
      wipedCount: this.wipedCount,
    };
  }

  private findOldestEvictableKey(): string | undefined {
    for (const [token, record] of this.sessions.entries()) {
      if (record.inFlight || record.promoting) continue;
      return token;
    }
    return undefined;
  }

  private generateUniqueToken(): string {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = `${EPHEMERAL_TOKEN_PREFIX}${randomBytes(16).toString("hex")}`;
      if (!this.sessions.has(candidate)) {
        return candidate;
      }
    }
    throw new Error("EPHEMERAL_TOKEN_GENERATION_FAILED");
  }
}

function isRecordExpired(
  record: EphemeralSessionRecord,
  nowMs: number,
): boolean {
  return (
    record.wiped ||
    nowMs >= record.expiresAtMs ||
    nowMs >= record.hardExpiresAtMs
  );
}

function zeroizeTurn(turn: EphemeralTurnRecord): void {
  turn.content = "";
  turn.provider = null;
  turn.model = null;
  turn.tokensIn = 0;
  turn.tokensOut = 0;
  turn.latencyMs = 0;
}

function zeroizeSessionRecord(record: EphemeralSessionRecord): void {
  record.wiped = true;
  record.inFlight = false;
  record.promoting = false;
  for (const turn of record.turns) {
    zeroizeTurn(turn);
  }
  record.turns.length = 0;
  record.title = "";
  record.employeeId = null;
  record.modelRef = null;
  record.totalChars = 0;
}

function positiveInt(value: number | undefined, fallback: number): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    return value;
  }
  return fallback;
}

function nonNegativeInt(value: number | undefined): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return 0;
}

function clampInt(value: number, min: number, max: number): number {
  const safe = Number.isFinite(value) ? Math.floor(value) : min;
  return Math.min(max, Math.max(min, safe));
}
