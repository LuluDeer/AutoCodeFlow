import { createHash } from "crypto";
import { AppError } from "../../common/errors/app-error";

/**
 * W43-F：执行器包灰度推送的**确定性选台**纯函数（单测锚点，与
 * appendPushHistoryEntry 同款纯函数先例）。
 *
 * ## 选台口径
 *
 * 同一组输入（执行器 id 集合 + 策略/批次/百分比）结果必须确定：同一台执行器
 * 在同一策略档位下要么恒入选、要么恒落选，不随推送顺序、在线抖动变化。
 *
 * - `ring`：按批次环 `canary|1|10|50|100`，每档对应固定目标百分比（见 RING_PERCENT）；
 * - `percent`：直接按目标百分比选台；
 * - 无策略（NULL）：旧的全量推送语义，不做哈希筛选。
 *
 * 分桶：`sha256(executorId)` 前 8 位十六进制取模 100 → 桶号 0..99；
 * 桶号 `< percent` 即入选。哈希只用于**均匀打散**，不做身份/安全判定。
 */

export const ROLLOUT_RINGS = ["canary", "1", "10", "50", "100"] as const;

export type RolloutRingKey = (typeof ROLLOUT_RINGS)[number];
export type RolloutStrategy = "ring" | "percent";

/** ring 批次环 → 目标百分比（canary 与 `1` 同为 1%，canary 表达「首批观察」语义）。 */
export const RING_PERCENT: Record<RolloutRingKey, number> = {
  canary: 1,
  "1": 1,
  "10": 10,
  "50": 50,
  "100": 100,
};

export interface ResolvedRollout {
  mode: RolloutStrategy;
  ring: RolloutRingKey | null;
  percent: number;
}

/** 执行器 id → 确定性桶号（0..99）。 */
export function rolloutBucket(executorId: string): number {
  const hex = createHash("sha256").update(executorId).digest("hex").slice(0, 8);
  return parseInt(hex, 16) % 100;
}

/**
 * 校验并归一化推送 DTO 的灰度入参。
 *
 * - `strategy` 缺省（undefined/空串）→ 返回 `null`：旧的全量推送，逐字节兼容；
 * - `strategy="ring"`：ring 必须属于 ROLLOUT_RINGS（缺省 canary），百分比取环档位；
 * - `strategy="percent"`：percent 必须是 1..100 的整数；
 * - 非法取值 → 抛 `EXECUTOR_PACKAGE_ROLLOUT_INVALID`（400）。
 */
export function resolveRollout(input: {
  strategy?: string | null;
  ring?: string | null;
  percent?: number | null;
}): ResolvedRollout | null {
  const strategy = (input.strategy ?? "").trim();
  if (!strategy) return null;

  if (strategy === "ring") {
    const ring = (input.ring ?? "canary").trim() as RolloutRingKey;
    if (!ROLLOUT_RINGS.includes(ring)) {
      throw new AppError("EXECUTOR_PACKAGE_ROLLOUT_INVALID", {
        field: "ring",
        value: input.ring ?? "",
      });
    }
    return { mode: "ring", ring, percent: RING_PERCENT[ring] };
  }

  if (strategy === "percent") {
    const percent = input.percent;
    if (
      typeof percent !== "number" ||
      !Number.isInteger(percent) ||
      percent < 1 ||
      percent > 100
    ) {
      throw new AppError("EXECUTOR_PACKAGE_ROLLOUT_INVALID", {
        field: "percent",
        value: percent ?? "",
      });
    }
    return { mode: "percent", ring: null, percent };
  }

  throw new AppError("EXECUTOR_PACKAGE_ROLLOUT_INVALID", {
    field: "strategy",
    value: strategy,
  });
}

/**
 * 按灰度策略从候选目标中选出本次推送的执行器 id 列表。
 * `rollout` 为 null 时原样返回全部候选 id（全量推送）。
 * 输出顺序沿用候选输入顺序（确定性：不按桶号重排，避免同批两次推送集合错位）。
 */
export function selectRolloutIds<T extends { id: string }>(
  targets: T[],
  rollout: ResolvedRollout | null,
): string[] {
  if (!rollout) return targets.map((t) => t.id);
  return targets
    .filter((t) => rolloutBucket(t.id) < rollout.percent)
    .map((t) => t.id);
}
