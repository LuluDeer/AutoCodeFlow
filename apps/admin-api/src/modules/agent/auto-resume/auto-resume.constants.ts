/**
 * Wave 19（w19-auto-resume）：崩溃后会话自动恢复（Session Auto-Resume）常量与类型。
 *
 * 三个可配项都从 env 经 ConfigService 读取：
 *  - `AGENT_SESSION_AUTO_RESUME_POLICY`：resume | ask | off（默认 off = 缺省关闭）
 *  - `AGENT_SESSION_AUTO_RESUME_SETTLE_MS`：marker 的 settle 窗口（默认 120s）
 *  - `AGENT_SESSION_AUTO_RESUME_CONCURRENCY`：单轮最多自动恢复数（默认 2）
 *
 * selectionLimit 固定 10：单轮候选最多取 10 条，避免一次扫描把整张表读出来。
 */

export const AUTO_RESUME_POLICIES = ["resume", "ask", "off"] as const;
export type AutoResumePolicy = (typeof AUTO_RESUME_POLICIES)[number];

export const AUTO_RESUME_POLICY_ENV = "AGENT_SESSION_AUTO_RESUME_POLICY";
export const AUTO_RESUME_SETTLE_MS_ENV = "AGENT_SESSION_AUTO_RESUME_SETTLE_MS";
export const AUTO_RESUME_CONCURRENCY_ENV =
  "AGENT_SESSION_AUTO_RESUME_CONCURRENCY";

export const AUTO_RESUME_DEFAULT_POLICY: AutoResumePolicy = "off";
export const AUTO_RESUME_DEFAULT_SETTLE_MS = 120_000;
export const AUTO_RESUME_DEFAULT_CONCURRENCY = 2;
export const AUTO_RESUME_SELECTION_LIMIT = 10;

/** 自动续跑消息的固定 actor / 正文（与人工发消息可区分）。 */
export const AUTO_RESUME_ACTOR = "system:auto-resume";
export const AUTO_RESUME_CONTINUE_TEXT = "继续";

/** 只读 ConfigService 的最小面（单测直接传 `{get}` 替身即可）。 */
export interface AutoResumeConfigSource {
  get(key: string): unknown;
}

/** GET /policy 的返回（同时是全部可调参数）。 */
export interface AutoResumePolicyView {
  policy: AutoResumePolicy;
  settleMs: number;
  concurrency: number;
  selectionLimit: number;
}

/** candidates / resumed 的最小候选形状（scan 结果逐字按此给）。 */
export interface AutoResumeCandidate {
  sessionId: string;
  turn: number;
}

/** GET /candidates 的候选卡片（带标题与时间，供后续前端恢复卡片展示）。 */
export interface AutoResumeCandidateCard extends AutoResumeCandidate {
  title: string | null;
  startedAt: string;
  resumeCount: number;
}

/** scan 的返回：candidates 为本轮命中的全部候选，resumed 为真正续跑的，skipped 为未成数。 */
export interface AutoResumeScanResult {
  policy: AutoResumePolicy;
  candidates: AutoResumeCandidate[];
  resumed: AutoResumeCandidate[];
  skipped: number;
}

function positiveInteger(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.trunc(n);
}

/** 读 `AGENT_SESSION_AUTO_RESUME_POLICY`；非法/缺省一律回落 off（失败方向=不动作）。 */
export function resolveAutoResumePolicy(
  config?: AutoResumeConfigSource | null,
): AutoResumePolicy {
  const raw = config?.get(AUTO_RESUME_POLICY_ENV);
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    if ((AUTO_RESUME_POLICIES as readonly string[]).includes(normalized)) {
      return normalized as AutoResumePolicy;
    }
  }
  return AUTO_RESUME_DEFAULT_POLICY;
}

/** 读 `AGENT_SESSION_AUTO_RESUME_SETTLE_MS`；缺失/非法/负数回落 120000。 */
export function resolveAutoResumeSettleMs(
  config?: AutoResumeConfigSource | null,
): number {
  const parsed = positiveInteger(config?.get(AUTO_RESUME_SETTLE_MS_ENV));
  return parsed === null ? AUTO_RESUME_DEFAULT_SETTLE_MS : parsed;
}

/** 读 `AGENT_SESSION_AUTO_RESUME_CONCURRENCY`；缺失/非法回落 2，并封顶 selectionLimit。 */
export function resolveAutoResumeConcurrency(
  config?: AutoResumeConfigSource | null,
): number {
  const parsed = positiveInteger(config?.get(AUTO_RESUME_CONCURRENCY_ENV));
  if (parsed === null) return AUTO_RESUME_DEFAULT_CONCURRENCY;
  return Math.min(Math.max(parsed, 1), AUTO_RESUME_SELECTION_LIMIT);
}

/** 解析当前完整策略快照（每次调用都重新读，配套 env 热读测试）。 */
export function resolveAutoResumeSettings(
  config?: AutoResumeConfigSource | null,
): AutoResumePolicyView {
  return {
    policy: resolveAutoResumePolicy(config),
    settleMs: resolveAutoResumeSettleMs(config),
    concurrency: resolveAutoResumeConcurrency(config),
    selectionLimit: AUTO_RESUME_SELECTION_LIMIT,
  };
}
