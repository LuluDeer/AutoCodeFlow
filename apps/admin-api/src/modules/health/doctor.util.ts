import { createHash } from "node:crypto";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import {
  DOCTOR_CHECK_IDS,
  type DoctorCheckId,
  type DoctorCheckItemDto,
  type DoctorCountsDto,
  type DoctorState,
} from "./dto/doctor.dto";

const DOCTOR_CHECK_ID_SET: ReadonlySet<string> = new Set(DOCTOR_CHECK_IDS);

/**
 * 严重度排序权重：problem > warn > unknown > ok。
 * 与既有健康面板口径一致：未知不假装正常，有明确告警或问题则优先浮出。
 */
const STATE_PRIORITY: Record<DoctorState, number> = {
  ok: 0,
  unknown: 1,
  warn: 2,
  problem: 3,
};

/** 匹配带路径/查询串/凭据段的 http(s) URL，用于在对外文案里剥离敏感片段。 */
const FULL_URL_RE = /https?:\/\/[^\s<>"'`|)\]]+/gi;

/**
 * 解析 `?checks=` 参数（支持逗号分隔字符串或字符串数组）。
 *
 * - 缺省 / 全空白 → 全部 7 项（固定顺序）；
 * - 合法子集 → 去重并按固定顺序返回；
 * - 含未知检查项名 → 抛 `VALIDATION_FAILED`（400），避免运维拼错字段名时静默漏检。
 */
export function parseRequestedChecks(
  raw?: string | readonly string[] | null,
): DoctorCheckId[] {
  if (raw == null) return [...DOCTOR_CHECK_IDS];

  const pieces = (Array.isArray(raw) ? raw : [raw])
    .flatMap((part) => String(part ?? "").split(","))
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0);

  if (pieces.length === 0) return [...DOCTOR_CHECK_IDS];

  const unknown = pieces.filter((token) => !DOCTOR_CHECK_ID_SET.has(token));
  if (unknown.length > 0) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `未知检查项：${unknown.slice(0, 10).join(", ")}；可选值：${DOCTOR_CHECK_IDS.join(", ")}`,
    });
  }

  const picked = new Set(pieces);
  return DOCTOR_CHECK_IDS.filter((id) => picked.has(id));
}

/** 汇总整体状态（problem > warn > unknown > ok；空列表按 unknown 处理）。 */
export function aggregateOverallState(
  checks: readonly Pick<DoctorCheckItemDto, "state">[],
): DoctorState {
  if (checks.length === 0) return "unknown";
  let worst: DoctorState = "ok";
  for (const item of checks) {
    if (STATE_PRIORITY[item.state] > STATE_PRIORITY[worst]) {
      worst = item.state;
    }
  }
  return worst;
}

/** 统计四态数量分布。 */
export function countDoctorStates(
  checks: readonly Pick<DoctorCheckItemDto, "state">[],
): DoctorCountsDto {
  let ok = 0;
  let warn = 0;
  let problem = 0;
  let unknown = 0;
  for (const item of checks) {
    if (item.state === "ok") ok += 1;
    else if (item.state === "warn") warn += 1;
    else if (item.state === "problem") problem += 1;
    else unknown += 1;
  }
  return { total: checks.length, ok, warn, problem, unknown };
}

/**
 * URL 脱敏：仅保留 `protocol//host`（剥除 userinfo、路径、查询串与 fragment）。
 * 非 http(s) 或畸形串返回固定占位，绝不把原始串带入指纹或报告。
 */
export function redactUrlToOrigin(rawUrl: string | null | undefined): string {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "non-http";
    }
    return `${parsed.protocol}//${parsed.host.toLowerCase()}`;
  } catch {
    return "invalid-url";
  }
}

/**
 * 文本彻底脱敏：先剥除任意完整 URL 的路径/查询串/userinfo，再走仓内唯一
 * `sanitizeSecrets`（清理 PEM/Bearer/Basic/JWT/长 hex/base64/高熵令牌）。
 */
export function sanitizeDoctorText(input: string, maxLength?: number): string {
  if (!input) return "";
  const urlRedacted = input.replace(FULL_URL_RE, (matched) => {
    const origin = redactUrlToOrigin(matched);
    return origin && origin !== "invalid-url"
      ? `${origin}/[REDACTED_PATH]`
      : "[REDACTED_URL]";
  });
  return sanitizeSecrets(urlRedacted, { maxLength });
}

/** 键序确定的 JSON 序列化，保证同一逻辑配置在不同查询/键序下指纹一致。 */
export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

/** 计算脱敏配置指纹（SHA-256 前 16 位小写十六进制）。 */
export function computeConfigFingerprint(
  redactedSnapshot: Record<string, unknown>,
): string {
  const canonical = stableStringify(redactedSnapshot);
  return createHash("sha256")
    .update(canonical, "utf8")
    .digest("hex")
    .slice(0, 16);
}

/** 分类 `SEC_SECRETS_KEY` 形态（仅输出类别，不暴露密钥本体或长度）。 */
export function classifySecretsKeyFormat(
  rawKey: string | null | undefined,
): "none" | "hex_256" | "base64_256" | "passphrase_stretched" {
  const trimmed = (rawKey ?? "").trim();
  if (!trimmed) return "none";
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return "hex_256";
  const b64 = trimmed.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), "=");
  if (padded.length === 44 && /^[A-Za-z0-9+/]+={0,2}$/.test(padded)) {
    if (Buffer.from(padded, "base64").length === 32) return "base64_256";
  }
  return "passphrase_stretched";
}

function escapeMarkdownCell(text: string): string {
  return sanitizeDoctorText(text)
    .replace(/\r?\n+/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

/**
 * 渲染可复制粘贴进工单/群聊的脱敏 Markdown 自检摘要。
 * 终道再经 `sanitizeDoctorText` 兜底，确保绝不泄露密钥、凭据或完整敏感 URL。
 */
export function renderDoctorSummaryMarkdown(input: {
  generatedAt: string;
  overallState: DoctorState;
  configFingerprint: string;
  counts: DoctorCountsDto;
  checks: readonly DoctorCheckItemDto[];
}): string {
  const { generatedAt, overallState, configFingerprint, counts, checks } =
    input;
  const lines: string[] = [
    "## AutoCodeFlow 控制面自检报告（只读 / 零消耗）",
    "",
    `- **总体状态**：\`${overallState.toUpperCase()}\`（异常 ${counts.problem} / 告警 ${counts.warn} / 未知 ${counts.unknown} / 正常 ${counts.ok}）`,
    `- **配置指纹**：\`${configFingerprint}\``,
    `- **生成时间**：\`${generatedAt}\``,
    "- **巡检模式**：绝对只读（零写库、零状态变更、零 LLM Token 消耗）",
    "",
    "| 检查项 | 状态 | 耗时 | 摘要 |",
    "| --- | --- | --- | --- |",
  ];

  for (const item of checks) {
    lines.push(
      `| \`${item.id}\` ${escapeMarkdownCell(item.title)} | \`${item.state.toUpperCase()}\` | ${item.durationMs}ms | ${escapeMarkdownCell(item.summary)} |`,
    );
  }

  const actionable = checks.filter(
    (c) => c.state !== "ok" && Boolean(c.remediation),
  );
  if (actionable.length > 0) {
    lines.push("", "### 建议处置项");
    for (const item of actionable) {
      lines.push(
        `- **\`${item.id}\`** (\`${item.state.toUpperCase()}\`): ${escapeMarkdownCell(item.remediation ?? "")}`,
      );
    }
  }

  return sanitizeDoctorText(lines.join("\n"));
}
