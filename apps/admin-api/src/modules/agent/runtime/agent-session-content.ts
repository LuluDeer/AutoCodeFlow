/**
 * AgentSessionService 的正文脱敏 / 事件正文 / 验证结论解析纯函数。
 *
 * R33：从 `agent-session.service.ts` 下沉（该文件在 size-caps 棘轮基线顶格，
 * 中止会话收口新增代码前必须先腾出空间）。函数体与既有行为逐字保持；
 * `agent-session.service.ts` 继续 re-export 同名符号，既有 import 路径不变。
 */
import {
  toAgentEventBody,
  type AgentEventBody,
} from "../entities/agent-event.entity";
import { sanitizeResult, sanitizeString } from "../tools/agent-sanitize.util";

/**
 * S7-G1 第五阶段：**正文的脱敏**（**复用共享实现**，不写第二套规则）。
 *
 * ## 规则本体只有一份
 * 规则来自 `tools/agent-sanitize.util.ts` 的 `sanitizeString`（转发到全仓唯一的
 * `common/utils/sanitize-secrets.util.ts`）：S-10 口径 + 键名剥离 + S1-C3 小写凭据。
 * 事件正文、步正文、工具错误文案三处**共用同一个函数**——安全控制上的复制等于
 * 下一次漂移（通知面就丢过小写凭据规则，见 `sanitize-secrets.util.ts` 头注）。
 *
 * ## 为什么**主表**也要脱敏（而不只是事件表）
 * 事件表（`agent_events`）是 append-only 的**取证副本**；主表
 * （`agent_steps.content` / `agent_tool_calls.errorMessage`）是**被读回来再外发**的
 * 权威源——三处读面都直接把它带出去：
 *   ① **上下文重建**：`rebuildMessages` 把 `step.content` 与台账行的
 *      `errorMessage` 回灌给模型（`replayedToolResult`）⇒ 凭据会被**再次外发给
 *      LLM provider**。事件表里那份脱敏副本管不到这一跳；
 *   ② **会话导出 / 详情 API**：`GET /agent/sessions/:id/export` 与详情接口原样
 *      返回 steps / toolCalls ⇒ 事件表的脱敏副本同样救不了这一跳；
 *   ③ **投影快照回落**：事件正文缺失时（存量事件 / 旁路写失败）投影回读主表行
 *      来渲染 ⇒ 主表明文会出现在审计投影里。
 *
 * ## 保留期（为什么说主表的脱敏比事件表更关键）
 * 事件表默认 180 天；主表侧的保留期是**分档且不完整**的：终态会话的 steps
 * 90 天、read 档 tool_calls 30 天，而**非终态会话**的 steps 与 read 档
 * tool_calls 不在清理谓词内（谓词要求会话终态）⇒ 事实上**没有保留期**；
 * write/dangerous 档 180 天（与事件表同档，但读面更多、保留期不短于事件表）。
 * 结论：明文在主表里的**暴露窗口不短于**事件表，在无保留期的那部分（非终态会话）
 * 反而更长——主表恰恰是「明文留存」的那一面。
 *
 * **而会话行（`agent_sessions`）比步骤行更极端：行永不删除。** 保留期只清
 * `agent_steps` / `agent_tool_calls` / `agent_approvals` / `agent_events`
 * （见 `agent-session-retention.service.ts`，谓词里 `agent_sessions` 只作为
 * 存在性判断出现）⇒ 会话行的正文一旦明文写入就是**永久留存**，没有任何窗口
 * 会把它清掉。它还有两条额外的外发读面：`summary` / `errorMessage` 进通知正文
 * （`AgentNotifyService.sessionFinished`，出口层有 `sanitizeNotificationText`
 * 兜底，但**库里的原文没有**）、`resultJson.conclusion` 被执行详情/导出 API
 * 原样返回。
 *
 * ## 两列同名 `resultJson`，纪律**不同**
 *   · `agent_tool_calls.resultJson`（工具结果）：上游 `ToolExecutorService` 已过
 *     `sanitizeResult`，本层**不再**脱敏——幂等但浪费，且结构脱敏跑第二遍会把
 *     成品（`AUTOFLOW_TOKEN=[REDACTED]`）再打一次码。
 *   · `agent_sessions.resultJson`（模型最终结论 `{ conclusion }`）：上游**零脱敏**，
 *     因此在 `finish()` 写入点用 `redactSessionResultForStorage` 打码。
 */
export function redactEventBodyText(raw: string): string {
  return sanitizeString(raw);
}

/**
 * 把一个「字符串 / 对象 / 空」的正文值包成事件正文信封（`payload.body.<slot>`）。
 *
 * 两种输入形态的来源不同，处理顺序也**必须**不同：
 *   · **字符串**（步 `content`、`errorMessage`）：就是自由文本，直接过文本规则
 *     （`redactEventBodyText`）。这里 `KEY=value` 形态是真实存在的（日志行、
 *     curl 命令），文本规则正是为它准备的。
 *   · **对象**（台账 `resultJson`）：**先按结构脱敏再序列化**（`sanitizeResult`：
 *     键名命中 `SECRET_KEYS_RE` 的整键替换 + 逐字符串走文本规则），**不能**反过来。
 *     实测反过来的后果：`{"env":"AUTOFLOW_TOKEN=abc123","password":"hunter2"}` 这种
 *     **紧凑 JSON 没有空白**，`([A-Z_]{3,}\s*=\s*)[^\s\n]+` 的 `[^\s\n]+` 会一路
 *     吃到整串结尾，正文被吞成 `{"env":"AUTOFLOW_TOKEN=[REDACTED]`——键名规则再也
 *     没有机会命中 `password`，而且事件里的正文凭空少了半截。
 *     结构化脱敏后**不再**跑第二遍文本规则：同一段 JSON 里若含 `AUTOFLOW_TOKEN=[REDACTED]`
 *     这样的成品，第二遍又会被贪婪匹配吞掉一次。
 *
 * 返回 null 的两种情况都要**如实**：没有值、空串。无法序列化的值（BigInt/函数）
 * 用可断言的占位 `[UNSERIALIZABLE]`——「没有正文」与「正文写不进去」不能靠 null
 * 混为一谈；「正文太大被截」另有 `truncated`。
 */
export function buildEventBody(value: unknown): AgentEventBody | null {
  // `== null` 同时覆盖 null 与 undefined —— 与本文件 `redactNullableText` /
  // `redactContextForStorage` 的同款写法一致（一处判据，不写两遍等价比较）。
  if (value == null) return null;

  if (typeof value === "string") {
    if (value.length === 0) return null;
    return toAgentEventBody(redactEventBodyText(value), value);
  }

  // 原文与脱敏后的副本各序列化一次：前者只用于 `originalBytes`（「原文多长」是
  // 事实，不该被脱敏的增删改写），后者才是落库正文。
  let rawJson: string;
  try {
    rawJson = JSON.stringify(value);
  } catch {
    return toAgentEventBody("[UNSERIALIZABLE]");
  }
  if (rawJson === undefined) return null;

  let sanitizedJson: string;
  try {
    sanitizedJson = JSON.stringify(sanitizeResult(value));
  } catch {
    sanitizedJson = "[UNSERIALIZABLE]";
  }
  if (sanitizedJson === undefined) sanitizedJson = "[UNSERIALIZABLE]";
  return toAgentEventBody(sanitizedJson, rawJson);
}

/**
 * 切片 D1：SOP 交付复核终态解析（纯函数，`finish` 的 verify: 旁路消费）。
 *
 * 约定：复核会话的 instruction 要求最终回复以单独一行
 * `VERDICT: pass|fail|unclear` 开头（sop.service.ts spawnVerificationSession）。
 * 解析纪律：
 *  · `resultJson.conclusion`（runtime succeeded 收敛点的最终 assistant 正文，
 *    已脱敏）是唯一输入；空 / 非字符串 = unclear；
 *  · VERDICT 行必须在**开头**（instruction 是这样要求的，且防止模型在
 *    正文中间引用该字样造成误判）；
 *  · 大小写不敏感、容忍行首/行尾空白——正文是模型自由文本，解析器按约定
 *    宽松收敛；
 *  · 解析不到 = `unclear`（fail-closed：没有可机器判定的结论，本身就是
 *    一种如实的验收结论，绝不落 passed）。
 */
export function parseVerificationVerdict(
  conclusion: unknown,
): "passed" | "failed" | "unclear" {
  if (typeof conclusion !== "string") return "unclear";
  const head = conclusion.slice(0, 2000);
  const m = /^\s*VERDICT:\s*(pass|fail|unclear)\b/i.exec(head);
  if (!m) return "unclear";
  const v = m[1].toLowerCase();
  return v === "pass" ? "passed" : v === "fail" ? "failed" : "unclear";
}
