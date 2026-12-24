import { createHash } from "node:crypto";

/**
 * W3-5 IM 审批卡片 payload 构造器（纯函数，无出站/无 DI）。
 *
 * 支持三种形态：钉钉 ActionCard JSON、飞书 interactive card JSON、markdown 降级文本。
 * 按钮回调值只携带不透明 `nonce` 与动作，不暴露审批单内部自增 id。
 */

/** 卡片按钮动作值（随卡片下发，回调原样回传）。 */
export interface CardButtonValue {
  nonce: string;
  action: "approve" | "deny";
}

/** 卡片展示数据（service 层从审批中心详情填充）。 */
export interface CardDisplayData {
  title: string;
  summary: string | null;
  nonce: string;
}

/** 出站 webhook 域名白名单（自定义机器人官方端点）。 */
export const CARD_OUTBOUND_HOST_WHITELIST = [
  "oapi.dingtalk.com",
  "api.dingtalk.com",
  "open.feishu.cn",
  "open.larksuite.com",
];

/** 请求体摘要（防重放账本落库用）。 */
export function computeBodyDigest(body: unknown): string {
  const normalized =
    typeof body === "string" ? body : JSON.stringify(body ?? {});
  return createHash("sha256").update(normalized).digest("hex");
}

/** 钉钉 ActionCard（带「批准 / 驳回」按钮）。 */
export function buildDingtalkActionCard(
  card: CardDisplayData,
): Record<string, unknown> {
  return {
    msgtype: "actionCard",
    actionCard: {
      title: card.title,
      text: [card.title, card.summary ?? ""].filter(Boolean).join("\n\n"),
      btnOrientation: "0",
      btns: [
        {
          title: "批准",
          actionURL: "#",
          btnColor: "primary",
          value: {
            nonce: card.nonce,
            action: "approve",
          } satisfies CardButtonValue,
        },
        {
          title: "驳回",
          actionURL: "#",
          btnColor: "danger",
          value: {
            nonce: card.nonce,
            action: "deny",
          } satisfies CardButtonValue,
        },
      ],
    },
  };
}

/** 飞书 interactive card（带主 / 危险两个按钮）。 */
export function buildFeishuInteractiveCard(
  card: CardDisplayData,
): Record<string, unknown> {
  return {
    msg_type: "interactive",
    card: {
      header: {
        title: { tag: "plain_text", content: card.title },
      },
      elements: [
        ...(card.summary ? [{ tag: "markdown", content: card.summary }] : []),
        {
          tag: "action",
          actions: [
            {
              tag: "button",
              text: { tag: "plain_text", content: "批准" },
              type: "primary",
              value: {
                nonce: card.nonce,
                action: "approve",
              } satisfies CardButtonValue,
            },
            {
              tag: "button",
              text: { tag: "plain_text", content: "驳回" },
              type: "danger",
              value: {
                nonce: card.nonce,
                action: "deny",
              } satisfies CardButtonValue,
            },
          ],
        },
      ],
    },
  };
}

/** markdown 降级文本（渠道只支持文本时使用）。 */
export function buildMarkdownFallback(card: CardDisplayData): {
  title: string;
  text: string;
} {
  return {
    title: card.title,
    text: [
      `## ${card.title}`,
      ...(card.summary ? [card.summary] : []),
      "请在审批中心完成批准 / 驳回操作。",
    ].join("\n"),
  };
}

/** 按渠道名选原生卡片构造器；未知渠道返回 null（调用方走 markdown 降级）。 */
export function buildNativeCard(
  channel: string,
  card: CardDisplayData,
): Record<string, unknown> | null {
  if (channel === "dingtalk") return buildDingtalkActionCard(card);
  if (channel === "feishu") return buildFeishuInteractiveCard(card);
  return null;
}
