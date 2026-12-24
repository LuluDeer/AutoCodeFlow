import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { isEncryptedSecret } from "../../common/utils/secret-crypto.util";
import { SecretsCryptoService } from "../../common/utils/secret-crypto.util.service";
import { SystemConfigService } from "../config/config.service";
import { AiProviderKeyState } from "./entities/ai-provider-key-state.entity";
import { AiOpsError } from "./ai-ops.errors";
import { describeErrorKind } from "./ai-fallback";
import { fingerprintSecret } from "./ai-quota.util";

/** 单把 Key 的管理面视图（不含明文，只有指纹与掩码前缀）。 */
export interface AiKeyView {
  fingerprint: string;
  maskedPreview: string;
  inPool: boolean;
  inCooldown: boolean;
  cooldownUntil: string | null;
  consecutiveFailures: number;
  totalCalls: number;
  totalFailures: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
}

/** Key 级可轮换错误：限流 / 鉴权失败 → 换一把健康 Key 再试。 */
const KEY_LEVEL_STATUS = new Set([401, 403, 429]);

/** 单把 Key 默认冷却 60s（与 provider 冷却同量级；可被 env 覆盖）。 */
const DEFAULT_KEY_COOLDOWN_SECONDS = 60;
const MAX_KEYS_PER_PROVIDER = 20;
const MAX_KEY_LENGTH = 512;

function statusOf(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const e = err as Record<string, unknown>;
  const response = e.response as { status?: unknown } | undefined;
  const status = Number(response?.status ?? e.status ?? e.statusCode);
  return Number.isFinite(status) && status >= 100 && status <= 599
    ? Math.floor(status)
    : null;
}

/**
 * W3-2：Provider 多 Key 池。
 *
 *  · 密钥本体加密存 `system_configs`（`ai.providers.<id>.apiKeys`，JSON 信封数组，
 *    `isSecret: true`）；旧单键 `apiKey` 完全保留兼容，与多键合并去重。
 *  · 非密状态（冷却 / 计数 / 指纹）落 `ai_provider_key_states`，绝不存明文或可逆密文。
 *  · 选 Key：进程内 round-robin 游标（Redis 不可用时的兜底口径与 provider 冷却一致），
 *    跳过冷却中的 Key；Key 级错误（401/403/429）冷却当前 Key 后轮换下一把健康 Key。
 */
@Injectable()
export class AiKeyPoolService {
  private readonly logger = new Logger(AiKeyPoolService.name);
  private readonly secretsCrypto: SecretsCryptoService;
  /** 进程内 RR 游标（providerId → 下一索引）。 */
  private readonly cursor = new Map<string, number>();
  private readonly keyCooldownMs: number;

  constructor(
    @InjectRepository(AiProviderKeyState)
    private readonly stateRepo: Repository<AiProviderKeyState>,
    private readonly systemConfig: SystemConfigService,
    config: ConfigService,
  ) {
    this.secretsCrypto = new SecretsCryptoService(config);
    const raw = Number(config.get("AI_KEY_COOLDOWN_SECONDS"));
    this.keyCooldownMs =
      (Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_KEY_COOLDOWN_SECONDS) *
      1_000;
  }

  private multiKeyKey(providerId: string): string {
    return `ai.providers.${providerId}.apiKeys`;
  }

  private singleKeyKey(providerId: string): string {
    return `ai.providers.${providerId}.apiKey`;
  }

  private decryptStored(stored: string): string {
    if (!isEncryptedSecret(stored)) return stored;
    if (!this.secretsCrypto.encryptionEnabled) {
      throw new Error(
        "SEC-02：provider apiKey 已加密落库，但当前未配置 SEC_SECRETS_KEY",
      );
    }
    return this.secretsCrypto.decryptValue(stored);
  }

  private encryptStored(plain: string): string {
    if (this.secretsCrypto.encryptionEnabled) {
      return this.secretsCrypto.encryptValue(plain);
    }
    return plain;
  }

  /** 读取某 provider 当前明文 Key 列表（多键在前，旧单键收尾去重；仅本服务内部使用）。 */
  async loadPlainKeys(providerId: string): Promise<string[]> {
    let multiRaw = "";
    try {
      multiRaw = (await this.systemConfig.findOne(this.multiKeyKey(providerId)))
        ?.value;
    } catch {
      multiRaw = "";
    }
    const plain: string[] = [];
    const seen = new Set<string>();
    if (multiRaw) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(multiRaw);
      } catch {
        parsed = [];
      }
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item !== "string" || !item.trim()) continue;
          let plainItem: string;
          try {
            plainItem = this.decryptStored(item);
          } catch (err) {
            this.logger.warn(
              `Key 解密失败（provider=${providerId}）：${err instanceof Error ? err.message : String(err)}`,
            );
            continue;
          }
          const trimmed = plainItem.trim();
          if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            plain.push(trimmed);
          }
        }
      }
    }

    // 旧单键兼容：并入池尾
    try {
      const single = (
        await this.systemConfig.findOne(this.singleKeyKey(providerId))
      )?.value;
      if (single && single !== "***") {
        const legacy = this.decryptStored(single).trim();
        if (legacy && !seen.has(legacy)) plain.push(legacy);
      }
    } catch {
      // 旧键缺失不影响多键池
    }
    return plain;
  }

  /** 管理面读：Key 指纹 / 掩码 / 冷却状态（绝不回传明文）。 */
  async listKeyViews(providerId: string): Promise<AiKeyView[]> {
    const plain = await this.loadPlainKeys(providerId);
    const inPool = new Set(plain.map((k) => fingerprintSecret(k)));
    const states = await this.stateRepo.find({ where: { providerId } });
    const now = Date.now();

    const views: AiKeyView[] = states.map((st) => {
      const cooled = !!(st.cooldownUntil && st.cooldownUntil.getTime() > now);
      return {
        fingerprint: st.keyFingerprint,
        maskedPreview: "",
        inPool: inPool.has(st.keyFingerprint),
        inCooldown: cooled,
        cooldownUntil: st.cooldownUntil ? st.cooldownUntil.toISOString() : null,
        consecutiveFailures: st.consecutiveFailures,
        totalCalls: Number(st.totalCalls),
        totalFailures: Number(st.totalFailures),
        lastSuccessAt: st.lastSuccessAt ? st.lastSuccessAt.toISOString() : null,
        lastFailureAt: st.lastFailureAt ? st.lastFailureAt.toISOString() : null,
      };
    });

    // 池内有、但状态行还没建的 Key（首次调用前）
    for (const k of plain) {
      const fp = fingerprintSecret(k);
      if (!states.some((s) => s.keyFingerprint === fp)) {
        views.push({
          fingerprint: fp,
          maskedPreview: this.mask(k),
          inPool: true,
          inCooldown: false,
          cooldownUntil: null,
          consecutiveFailures: 0,
          totalCalls: 0,
          totalFailures: 0,
          lastSuccessAt: null,
          lastFailureAt: null,
        });
      } else {
        const v = views.find((x) => x.fingerprint === fp);
        if (v) v.maskedPreview = this.mask(k);
      }
    }
    return views.sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
  }

  private mask(plain: string): string {
    const head = plain.slice(0, 3);
    return `${head}•••${plain.slice(-2)}`;
  }

  /** 保存多 Key 池（整体替换语义）；加密落库并同步非密状态行。 */
  async saveKeys(providerId: string, keys: string[]): Promise<void> {
    if (!Array.isArray(keys)) {
      throw new AiOpsError("AI_KEY_POOL_INVALID", {
        detail: "keys 必须是数组",
      });
    }
    const normalized: string[] = [];
    const seen = new Set<string>();
    for (const raw of keys) {
      if (typeof raw !== "string") {
        throw new AiOpsError("AI_KEY_POOL_INVALID", {
          detail: "每把 Key 必须是字符串",
        });
      }
      const trimmed = raw.trim();
      if (!trimmed || trimmed === "***") continue;
      if (trimmed.length > MAX_KEY_LENGTH) {
        throw new AiOpsError("AI_KEY_POOL_INVALID", {
          detail: `Key 长度超限（≤${MAX_KEY_LENGTH}）`,
        });
      }
      if (seen.has(trimmed)) continue;
      seen.add(trimmed);
      normalized.push(trimmed);
    }
    if (normalized.length > MAX_KEYS_PER_PROVIDER) {
      throw new AiOpsError("AI_KEY_POOL_INVALID", {
        detail: `单 provider 最多 ${MAX_KEYS_PER_PROVIDER} 把 Key`,
      });
    }

    const envelopes = normalized.map((k) => this.encryptStored(k));
    await this.systemConfig.upsert({
      key: this.multiKeyKey(providerId),
      value: JSON.stringify(envelopes),
      description: `provider ${providerId} 的多把 API Key（加密 JSON 数组）`,
      isSecret: true,
    });

    // 同步状态行：池内指纹确保存在；脱离池的指纹删除状态行
    const fps = new Set(normalized.map((k) => fingerprintSecret(k)));
    const existing = await this.stateRepo.find({ where: { providerId } });
    for (const st of existing) {
      if (!fps.has(st.keyFingerprint)) {
        await this.stateRepo.remove(st);
      }
    }
    for (const fp of fps) {
      const row = existing.find((s) => s.keyFingerprint === fp);
      if (!row) {
        await this.stateRepo.insert({ providerId, keyFingerprint: fp });
      }
    }
  }

  /** 删除指定指纹的 Key（同时清状态行）。 */
  async removeKey(providerId: string, fingerprint: string): Promise<void> {
    const plain = await this.loadPlainKeys(providerId);
    const target = plain.find((k) => fingerprintSecret(k) === fingerprint);
    if (!target) {
      throw new AiOpsError("AI_KEY_NOT_FOUND", { providerId, fingerprint });
    }
    const remaining = plain.filter((k) => fingerprintSecret(k) !== fingerprint);
    await this.saveKeys(providerId, remaining);
  }

  /** 重置某 provider 全部（或指定指纹）Key 的冷却。 */
  async resetCooldown(providerId: string, fingerprint?: string): Promise<void> {
    const rows = fingerprint
      ? await this.stateRepo.find({
          where: { providerId, keyFingerprint: fingerprint },
        })
      : await this.stateRepo.find({ where: { providerId } });
    if (fingerprint && rows.length === 0) {
      throw new AiOpsError("AI_KEY_NOT_FOUND", { providerId, fingerprint });
    }
    for (const row of rows) {
      row.cooldownUntil = null;
      row.consecutiveFailures = 0;
      // adr-026-exempt: 手动重置 Key 冷却：清空 cooldownUntil 与连续失败计数为幂等值
      await this.stateRepo.save(row);
    }
  }

  /**
   * 用 Key 池执行一次远端调用：健康 Key 按 RR 轮换；Key 级错误冷却当前 Key 后
   * 试下一把；非 Key 级错误原样上抛（交给 provider 备选链决策）。
   * 池为空时退化为单次调用（沿用 route.apiKey 的旧路径，行为不变）。
   */
  async invokeWithKeys<T>(
    providerId: string,
    fn: (
      key: string | undefined,
      fingerprint: string | undefined,
    ) => Promise<T>,
  ): Promise<T> {
    const plain = await this.loadPlainKeys(providerId);
    if (plain.length === 0) {
      return fn(undefined, undefined);
    }

    const plainByFp = new Map(plain.map((k) => [fingerprintSecret(k), k]));
    const states = await this.stateRepo.find({ where: { providerId } });
    const stateByFp = new Map(states.map((s) => [s.keyFingerprint, s]));
    const now = Date.now();

    const healthy: string[] = [];
    const cooled: string[] = [];
    for (const fp of plainByFp.keys()) {
      const st = stateByFp.get(fp);
      const isCooled = !!(
        st?.cooldownUntil && st.cooldownUntil.getTime() > now
      );
      (isCooled ? cooled : healthy).push(fp);
    }

    const order = [...this.rotate(healthy, providerId), ...cooled];
    if (order.length === 0) return fn(undefined, undefined);

    let lastErr: unknown;
    for (const fp of order) {
      const key = plainByFp.get(fp);
      try {
        const result = await fn(key, fp);
        await this.reportSuccess(providerId, fp);
        return result;
      } catch (err) {
        lastErr = err;
        if (!this.isKeyLevelError(err)) throw err;
        await this.reportFailure(providerId, fp, describeErrorKind(err));
        // 继续下一把健康 Key
      }
    }
    throw lastErr;
  }

  private isKeyLevelError(err: unknown): boolean {
    return KEY_LEVEL_STATUS.has(statusOf(err) ?? -1);
  }

  /** RR 轮换：按进程内游标旋转数组，返回新顺序。 */
  private rotate<T>(list: T[], providerId: string): T[] {
    if (list.length <= 1) return [...list];
    const next = this.cursor.get(providerId) ?? 0;
    this.cursor.set(providerId, (next + 1) % list.length);
    const shift = next % list.length;
    return [...list.slice(shift), ...list.slice(0, shift)];
  }

  /** 记成功：清冷却、连续失败归零、记成功时间与总调用。 */
  async reportSuccess(providerId: string, fingerprint: string): Promise<void> {
    const row = await this.ensureRow(providerId, fingerprint);
    row.consecutiveFailures = 0;
    row.cooldownUntil = null;
    row.lastSuccessAt = new Date();
    row.totalCalls = String(Number(row.totalCalls) + 1);
    // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写），不覆盖并发写入的既有状态
    await this.stateRepo.save(row);
  }

  /** 记失败：连续失败 +1、冷却一个窗口、记失败时间与失败计数。 */
  async reportFailure(
    providerId: string,
    fingerprint: string,
    errorKind: string,
  ): Promise<void> {
    const row = await this.ensureRow(providerId, fingerprint);
    row.consecutiveFailures += 1;
    row.cooldownUntil = new Date(Date.now() + this.keyCooldownMs);
    row.lastFailureAt = new Date();
    row.totalCalls = String(Number(row.totalCalls) + 1);
    row.totalFailures = String(Number(row.totalFailures) + 1);
    // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写），不覆盖并发写入的既有状态
    await this.stateRepo.save(row);
    void errorKind;
  }

  private async ensureRow(providerId: string, fingerprint: string) {
    const existing = await this.stateRepo.findOneBy({
      providerId,
      keyFingerprint: fingerprint,
    });
    if (existing) return existing;
    // 新建实体必须显式初始化 bigint 字符串计数器：DB default 0 在 INSERT 前
    // 不会回填到实体属性，直接 Number(row.totalCalls)+1 会算出 "NaN" 并触发
    // PG 22P02（真执行器/LLM 链路实测抓出）。
    return this.stateRepo.create({
      providerId,
      keyFingerprint: fingerprint,
      totalCalls: "0",
      totalFailures: "0",
      consecutiveFailures: 0,
    });
  }
}
