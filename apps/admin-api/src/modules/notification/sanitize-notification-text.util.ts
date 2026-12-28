/**
 * A-5: 出站通知正文脱敏（通知面的**薄封装**，规则本体不在这里）。
 *
 * 执行失败告警的 errorSummary 直接取 errorMessage/logs 原文（截 500 字符）进
 * IM/邮件——任务日志里的 env 赋值、Bearer token、长 hex/base64 密钥、以及
 * **小写/混写凭据**（`apiKey=…` / `token: …`）会原样外发到第三方渠道。
 *
 * 规则本体在 `common/utils/sanitize-secrets.util.ts`（通知 / AI / SOP / Agent
 * 四个面唯一实现）。本文件只做转发：**通知面不截断**——正文长度由上游自控
 * （listener 已截 500），截断会吞掉非敏感的排障信息；这是「展示策略」而非
 * 「规则」，与共享实现的规则集完全一致（`check-sanitize-parity.mjs` 逐入口比对）。
 *
 * 历史教训（不要再犯）：本文件此前保存的是 `ai.service.ts` 那份四条规则的
 * **复制**，而 agent 侧另有五条规则的实现；两份各自演化，于是通知正文里
 * `apiKey` 赋值形态（形如 `apiKey` 后接一个 `sk-live-…` 假值） 一直是明文——见共享实现的文件头注。
 */
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";

export function sanitizeNotificationText(input: string): string {
  return sanitizeSecrets(input);
}

/**
 * A-5/P2: 出站通知载荷的 title/content 脱敏（同一份规则，避免发送路径各自
 * 实现）。NotificationService.sanitizeOutbound（sendToChannels / sendWebhook /
 * testChannel）与 NotificationConfigService.sendTest 共用本函数。
 */
export function sanitizeNotificationPayload<
  T extends { title: string; content: string },
>(payload: T): T {
  return {
    ...payload,
    title: sanitizeNotificationText(payload.title),
    content: sanitizeNotificationText(payload.content),
  };
}

/**
 * W11-1：脱敏命中信号（只统计，不新增任何规则）。
 *
 * 以 `sanitizeNotificationText` 的输出与原文差值判定是否发生脱敏；`[REDACTED…]`
 * 标记计数作为命中次数（原文自带标记时按差值扣除，至少为 1）。
 * `changedFields` 仅含 `title`/`content` 中真正变化的字段；供通知出站写
 * append-only 审计使用，绝不把正文带回审计。
 */
export interface NotificationRedactionSignals {
  payload: { title: string; content: string };
  redactedFields: string[];
  matchCount: number;
}

const REDACTION_MARKER_RE = /\[REDACTED(?:_[A-Z_]+)?\]/g;

function countRedactionMarkers(text: string): number {
  return (text.match(REDACTION_MARKER_RE) ?? []).length;
}

export function sanitizeNotificationPayloadWithSignals<
  T extends { title: string; content: string },
>(payload: T): { payload: T; signals: NotificationRedactionSignals } {
  const title = sanitizeNotificationText(payload.title);
  const content = sanitizeNotificationText(payload.content);
  const changedFields: string[] = [];
  let matchCount = 0;
  if (title !== payload.title) {
    changedFields.push("title");
    matchCount += Math.max(
      1,
      countRedactionMarkers(title) - countRedactionMarkers(payload.title),
    );
  }
  if (content !== payload.content) {
    changedFields.push("content");
    matchCount += Math.max(
      1,
      countRedactionMarkers(content) - countRedactionMarkers(payload.content),
    );
  }
  return {
    payload: { ...payload, title, content },
    signals: {
      payload: { title, content },
      redactedFields: changedFields,
      matchCount,
    },
  };
}

/** 便捷只读判定：同一份规则下该文本是否会被脱敏。 */
export function detectNotificationRedaction(input: string): {
  redacted: boolean;
  matchCount: number;
} {
  const output = sanitizeNotificationText(input);
  const redacted = output !== input;
  return {
    redacted,
    matchCount: redacted
      ? Math.max(
          1,
          countRedactionMarkers(output) - countRedactionMarkers(input),
        )
      : 0,
  };
}
