import {
  LOOP_GUARD_DEFAULT_CONFIG,
  type LoopGuardConfig,
} from "./loop-guard.constants";

const CONFIG_FIELDS = ["windowMs", "maxTurns", "cooldownMs"] as const;
type ConfigField = (typeof CONFIG_FIELDS)[number];

function configLimit(field: ConfigField): { min: number; max: number } {
  switch (field) {
    case "windowMs":
      return { min: 1_000, max: 86_400_000 };
    case "maxTurns":
      return { min: 1, max: 10_000 };
    case "cooldownMs":
      return { min: 0, max: 86_400_000 };
  }
}

function isValidField(field: ConfigField, value: unknown): value is number {
  const limit = configLimit(field);
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= limit.min &&
    value <= limit.max
  );
}

export interface LoopGuardConfigValidation {
  ok: boolean;
  config: LoopGuardConfig;
  detail?: string;
}

/**
 * PUT /loop-guard/config 的配置校验（严格）：三字段全给、整数且在界内。
 * 非法时返回可读 detail（供 LOOP_GUARD_INVALID_CONFIG 的 {{detail}} 插值）。
 */
export function validateLoopGuardConfigInput(
  input: unknown,
): LoopGuardConfigValidation {
  const fallback: LoopGuardConfig = { ...LOOP_GUARD_DEFAULT_CONFIG };
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, config: fallback, detail: "body must be an object" };
  }
  const raw = input as Record<string, unknown>;
  const config: LoopGuardConfig = { ...LOOP_GUARD_DEFAULT_CONFIG };
  for (const field of CONFIG_FIELDS) {
    const value = raw[field];
    const limit = configLimit(field);
    if (!isValidField(field, value)) {
      return {
        ok: false,
        config: fallback,
        detail: `${field} must be an integer within [${limit.min}, ${limit.max}]`,
      };
    }
    config[field] = value;
  }
  return { ok: true, config };
}

/** 读 system_config 的已存 JSON；缺字段/坏值按字段回落默认，整体坏 JSON 全默认。 */
export function parseStoredLoopGuardConfig(
  raw: string | null | undefined,
): LoopGuardConfig {
  const config: LoopGuardConfig = { ...LOOP_GUARD_DEFAULT_CONFIG };
  if (!raw) return config;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      return config;
    }
    const source = parsed as Record<string, unknown>;
    for (const field of CONFIG_FIELDS) {
      if (isValidField(field, source[field])) {
        config[field] = source[field] as number;
      }
    }
    return config;
  } catch {
    return config;
  }
}

/** checkAndHit 的直接入参也守同一值域（防御性，非 HTTP 入口）。 */
export function isValidLoopGuardConfig(config: {
  windowMs: number;
  maxTurns: number;
  cooldownMs: number;
}): boolean {
  return CONFIG_FIELDS.every((field) => isValidField(field, config[field]));
}
