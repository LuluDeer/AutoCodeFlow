/**
 * 「测试连接」结果的**展示归类**（FR-04，纯函数，无 React / Electron 依赖）。
 *
 * ## 背景
 *
 * 主进程 `config:test-connection`（connection-probe.ts）在目标地址**尚未保存**
 * 且命中私网/回环/链路本地/元数据段时，会直接拒绝并发起请求——这是防 SSRF
 * 的**有意设计**（security-policy.ts 头注），不能放宽。地址保存之后，与已保存
 * 地址同源的目标即可正常测试。
 *
 * 问题只在呈现：IPC 回包只有 `{ ok, message }`，**没有原因码**，拒绝文案由主
 * 进程按界面语言拼成完整字符串下发（zh/en 两个字面量）。而地址输入框的占位
 * 示例本身就是 `http://192.168.1.10:3001`——用户照着填却得到「已拒绝连接测试」，
 * 看起来像出了错。
 *
 * ## 本模块做什么
 *
 * 只做**识别 + 换文案**：把主进程下发的那一条特定消息认出来，标成
 * `needsSave`，由调用方改用中性提示并就地给出「保存」入口。**不触碰**主进程
 * 的判定、不放宽拦截、也不影响其它任何失败原因的原文。
 *
 * 为什么按文案识别而不是原因码：原因码需要改主进程 IPC 契约（不在本次改动
 * 边界内）。两个字面量与 connection-probe.ts 的 `blockedTargetMessage` 逐字
 * 对应，并由 `connection-test-view.selftest.mjs` 钉住；主进程改文案时该
 * selftest 会先红，届时再同步。
 */

export interface ConnectionTestOutcome {
  /** 原始 IPC 结果（透传，供调用方照常落 state）。 */
  raw: { ok: boolean; message: string };
  /**
   * true = 「这是内网地址，保存后即可测试连接」这一条：未保存的私网/回环目标
   * 被安全策略拦下。**不是**连接失败——目标可能完全正常，只是还没保存。
   */
  needsSave: boolean;
}

/** 与主进程 connection-probe.ts `blockedTargetMessage` 的 zh / en 字面量逐字对应。 */
const BLOCKED_TARGET_MESSAGES: readonly string[] = [
  '已拒绝连接测试：目标为私网/回环/链路本地/元数据地址',
  'Connection test blocked: target is a private / loopback / link-local / metadata address',
];

/** 归一化比较：忽略首尾空白与连续空白（主进程将来微调排版也不会漏判）。 */
function normalizeMessage(message: string): string {
  return message.replace(/\s+/g, ' ').trim();
}

const BLOCKED_TARGET_NORMALIZED: ReadonlySet<string> = new Set(
  BLOCKED_TARGET_MESSAGES.map(normalizeMessage),
);

/** 主进程下发的连接测试消息是否为「未保存的私网目标被拦下」。 */
export function isUnsavedPrivateTargetMessage(message: unknown): boolean {
  if (typeof message !== 'string') return false;
  return BLOCKED_TARGET_NORMALIZED.has(normalizeMessage(message));
}

/** 把一次 IPC 回包归类为展示用结果。 */
export function classifyConnectionTest(raw: { ok: boolean; message: string }): ConnectionTestOutcome {
  return { raw, needsSave: !raw.ok && isUnsavedPrivateTargetMessage(raw.message) };
}

/**
 * 「保存成功后是否提示『现在可以测试连接了』」。
 *
 * 只在**地址刚刚被保存、且此前未能测试**时成立：
 *   · 保存前的地址 ≠ 保存后的地址（地址确实变了）；
 *   · 保存后的地址就是被拦下的那个（用户没有在保存前又改掉它）；
 *   · 被拦下的那条提示仍然挂着（`pending === true`）。
 * 三个条件缺一不提示——避免每次保存任何无关设置都冒出测试提示。
 */
export function shouldPromptRetestAfterSave(input: {
  pendingRetest: boolean;
  testedUrl: string;
  savedBefore: unknown;
  savedAfter: unknown;
}): boolean {
  if (!input.pendingRetest) return false;
  const target = String(input.testedUrl ?? '').trim();
  if (target === '') return false;
  const before = String(input.savedBefore ?? '').trim();
  const after = String(input.savedAfter ?? '').trim();
  return after === target && before !== after;
}
