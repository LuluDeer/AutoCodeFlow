import { createHash } from "node:crypto";

import {
  generateShareToken,
  hashShareToken,
  isShareUsable,
  stripStepForShare,
} from "../live-share.util";
import { makeStep } from "./liveshare.test-fixtures";

describe("live-share.util", () => {
  it("hashShareToken 是 sha256 的 64 位小写 hex，确定性且与原文不同", () => {
    expect(hashShareToken("abc")).toBe(
      createHash("sha256").update("abc").digest("hex"),
    );
    expect(hashShareToken("abc")).toHaveLength(64);
    expect(hashShareToken("abc")).toBe(hashShareToken("abc"));
    expect(hashShareToken("abc")).not.toBe("abc");
  });

  it("generateShareToken 生成 32 字节随机数的 64 位小写 hex，且不重复", () => {
    const a = generateShareToken();
    const b = generateShareToken();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(b).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
    expect(Buffer.from(a, "hex")).toHaveLength(32);
  });

  it("isShareUsable：未撤销未过期才可用，过期或撤销为 false", () => {
    const now = new Date("2026-12-25T12:00:00.000Z");
    expect(
      isShareUsable(
        { revokedAt: null, expiresAt: new Date(now.getTime() + 1000) },
        now,
      ),
    ).toBe(true);
    expect(
      isShareUsable(
        { revokedAt: null, expiresAt: new Date(now.getTime() - 1000) },
        now,
      ),
    ).toBe(false);
    expect(
      isShareUsable(
        {
          revokedAt: new Date(now.getTime() - 1),
          expiresAt: new Date(now.getTime() + 1000),
        },
        now,
      ),
    ).toBe(false);
    expect(
      isShareUsable({ revokedAt: null, expiresAt: new Date(now) }, now),
    ).toBe(false);
  });

  it("stripStepForShare 只给 seq/role/content/createdAt，绝不带 toolCallsJson 与工具参数", () => {
    const step = makeStep(7, {
      content: "工具执行前的正文",
      toolCallsJson: [
        {
          id: "call_7",
          name: "bash",
          arguments: '{"command":"rm -rf /secret","apiKey":"sk-secret"}',
        },
      ],
      toolCallId: "call_7",
      reasoning: "内部推理",
      tokensIn: 11,
      tokensOut: 22,
    });
    const out = stripStepForShare(step, 100);
    expect(out).toEqual({
      seq: 7,
      role: step.role,
      content: "工具执行前的正文",
      createdAt: step.createdAt,
    });
    expect(Object.keys(out).sort()).toEqual([
      "content",
      "createdAt",
      "role",
      "seq",
    ]);
    const serialized = JSON.stringify(out);
    expect(serialized).not.toContain("toolCallsJson");
    expect(serialized).not.toContain("toolCallId");
    expect(serialized).not.toContain("bash");
    expect(serialized).not.toContain("rm -rf");
    expect(serialized).not.toContain("sk-secret");
    expect(serialized).not.toContain("reasoning");
    // 原对象不被改动。
    expect(step.toolCallsJson).toHaveLength(1);
  });
});
