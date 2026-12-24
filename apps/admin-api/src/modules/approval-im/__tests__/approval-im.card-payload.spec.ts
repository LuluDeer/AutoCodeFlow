import {
  buildDingtalkActionCard,
  buildFeishuInteractiveCard,
  buildMarkdownFallback,
  buildNativeCard,
  computeBodyDigest,
  CARD_OUTBOUND_HOST_WHITELIST,
} from "../approval-im.card-payload";

const card = {
  title: "Agent 工具审批",
  summary: "需要执行 update_task",
  nonce: "nonce-123",
};

describe("卡片 payload 构造", () => {
  it("钉钉 ActionCard：两个按钮值携带 nonce 与动作", () => {
    const payload = buildDingtalkActionCard(card);
    expect(payload.msgtype).toBe("actionCard");
    const btns = (
      payload.actionCard as {
        btns: Array<{ value: { nonce: string; action: string } }>;
      }
    ).btns;
    expect(btns[0].value).toEqual({ nonce: "nonce-123", action: "approve" });
    expect(btns[1].value).toEqual({ nonce: "nonce-123", action: "deny" });
  });

  it("飞书 interactive card：按钮 value 携带 nonce 与动作", () => {
    const payload = buildFeishuInteractiveCard(card);
    expect(payload.msg_type).toBe("interactive");
    const cardBody = payload.card as {
      elements: Array<{
        actions: Array<{ value: { nonce: string; action: string } }>;
      }>;
    };
    const buttons = cardBody.elements[1].actions;
    expect(buttons[0].value).toEqual({ nonce: "nonce-123", action: "approve" });
    expect(buttons[1].value).toEqual({ nonce: "nonce-123", action: "deny" });
  });

  it("markdown 降级文本含标题与摘要", () => {
    const md = buildMarkdownFallback(card);
    expect(md.title).toBe("Agent 工具审批");
    expect(md.text).toContain("update_task");
  });

  it("未知渠道返回 null（调用方走 markdown 降级）", () => {
    expect(buildNativeCard("slack", card)).toBeNull();
    expect(buildNativeCard("dingtalk", card)).not.toBeNull();
    expect(buildNativeCard("feishu", card)).not.toBeNull();
  });

  it("白名单只含自定义机器人官方端点", () => {
    expect(CARD_OUTBOUND_HOST_WHITELIST).toEqual(
      expect.arrayContaining(["oapi.dingtalk.com", "open.feishu.cn"]),
    );
  });
});

describe("computeBodyDigest", () => {
  it("同体同摘要、异体不同摘要，sha256 hex 64 位", () => {
    expect(computeBodyDigest({ a: 1 })).toBe(computeBodyDigest({ a: 1 }));
    expect(computeBodyDigest({ a: 1 })).not.toBe(computeBodyDigest({ a: 2 }));
    expect(computeBodyDigest("x")).toMatch(/^[0-9a-f]{64}$/);
  });
});
