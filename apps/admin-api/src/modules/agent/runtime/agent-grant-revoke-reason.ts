import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";

/**
 * R307-A：撤销会话级免审授权时可选「撤销原因」的写端归一化与读端投影配对工具。
 *
 * ## 写端 ↔ 读端的分工（**不要**在任一端重复另一端的职责）
 *
 * · `normalizeRevokeReason`（**写端**，进 `audit_logs.detail.reason` 之前调用）：
 *   顺序固定为 **先脱敏 → 再 trim → 判空**。脱敏复用全仓唯一的
 *   `sanitizeSecrets`（不自写第二套规则），打码后按 200 兜底截断；trim 后非空才
 *   返回字符串，空串 / 纯空格 / 非字符串 / 脱敏后为空 ⇒ `undefined`（审计 `detail`
 *   里**不写** `reason` 键，而不是写 `null`，便于历史读面区分「未填」与「填了空」）。
 *   1..200 的长度校验由全局 ValidationPipe 在管道层 400，这里不静默截断原始输入。
 *
 * · `readRevokeReason`（**读端**，历史投影时调用）：只做宽松类型回落，**不再二次
 *   脱敏**——写入端已经脱过敏，读面再跑一遍脱敏会把占位符 / 正常文本双重改写。
 *   非字符串（数字 / 对象 / null）、缺失、trim 后空串、超长（>200 的历史脏数据）
 *   一律回 `null`，**不抛异常**：一条脏数据不能让整页历史 500。
 */

/** 写端：脱敏 → trim → 判空；未填返回 `undefined`（不落 `reason` 键）。 */
export function normalizeRevokeReason(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const sanitized = sanitizeSecrets(raw, { maxLength: 200 });
  const trimmed = sanitized.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** 读端：宽松投影 `detail.reason`；脏数据回落 `null`，不抛、不二次脱敏。 */
export function readRevokeReason(detail: unknown): string | null {
  const detailObj = (detail ?? null) as Record<string, unknown> | null;
  const raw = detailObj?.reason;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 200) return null;
  return trimmed;
}
