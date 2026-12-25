/**
 * C6（发送幂等键）：客户端 `clientMessageId` 的**唯一**字符/长度口径。
 *
 * 为什么单独一个文件而不是写在 DTO 里：同一个判据有两处必须一致——
 *   · HTTP 边界：`AgentMessageDto` 的 `@Matches` 负责判 400（非法格式不外发到服务层）；
 *   · 持久化边界：`AgentSessionService.appendStep` / `findStepByClientMessageId` 在
 *     落库/回读前再归一化一次（内部调用方不走 DTO 校验，不能假设入参已合法）。
 * 两处若各写一份正则，迟早出现「DTO 放行、服务层认为非法」的静默不一致。
 *
 * 为什么是 `[A-Za-z0-9_-]{1,64}`：
 *   · 客户端带的是 outbox 条目 id（`o<base36>[-n]`）或直发生成的稳定 id，字符集只需
 *     这两类；收紧到 URL/日志/JSON 都无需转义的子集，避免编码差异把同一个键变成两个。
 *   · 64 上限与列宽 `varchar(64)` 对齐：超长不可能落库，必须在边界就拒。
 *   · **空串按「没有带」处理**（返回 null），不当作一个合法的键：否则所有空串请求
 *     会被服务端当成同一条消息去重，第二条用户消息就会消失。
 */
export const CLIENT_MESSAGE_ID_MAX_LENGTH = 64;

/** 允许的字符集与长度（字符数，非字节）。 */
export const CLIENT_MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * 归一化 + 校验：非字符串 / 空串 / 超长 / 含非法字符 ⇒ `null`（= 未提供幂等键）。
 *
 * 返回值只做 trim，不改大小写与内容——键是**客户端的事实**，服务端不得改写它，
 * 否则同一次重试在两次请求里会被归一化成两个不同的键。
 */
export function normalizeClientMessageId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > CLIENT_MESSAGE_ID_MAX_LENGTH) return null;
  return CLIENT_MESSAGE_ID_PATTERN.test(trimmed) ? trimmed : null;
}
