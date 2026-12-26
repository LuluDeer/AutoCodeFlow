import {
  projectSession,
  type ProjectionEvent,
  type ProjectionSnapshot,
} from "../agent-event-projection";

function event(
  seq: number,
  kind: string,
  payload?: ProjectionEvent["payload"],
  causedBySeq?: number,
): ProjectionEvent {
  return { seq, kind, payload, causedBySeq };
}

function projectCalls(
  ids: string[],
  events: ProjectionEvent[],
  toolCalls?: ProjectionSnapshot["toolCalls"],
) {
  const step = {
    stepId: "s",
    role: "assistant",
    stepSeq: 1,
    toolCallCount: ids.length,
  };
  const calls = ids.map((id) => ({
    id,
    type: "function" as const,
    function: { name: "read", arguments: "{}" },
  }));
  const result = projectSession([event(1, "step_appended", step), ...events], {
    systemPrompt: "system",
    steps: { s: { content: "", toolCalls: calls } },
    toolCalls,
  });
  const replies = result.messages
    .slice(2)
    .map((m) => [m.tool_call_id, m.content]);
  return { ...result, replies };
}

function pending(seq: number, toolCallId: string, approvalId?: string) {
  const payload = { toolCallId, approvalId, status: "awaiting_approval" };
  return event(seq, "tool_call_recorded", payload, 1);
}

const changed = "tool_call_status_changed";
const decided = "approval_decided";
const ok = { status: "ok", hasResult: true };

describe("projectSession 不完整历史的消息和取证缺口", () => {
  it("乱序且缺快照的步按序还原正文，不凭工具数量虚构调用或配对", () => {
    const step = (stepId: string, text: string) => ({
      stepId,
      body: { content: { text } },
    });
    const assistant = { ...step("a", "答"), role: "assistant", stepSeq: 2 };
    const tool = { ...step("t", "工具结果"), role: "tool", stepSeq: 3 };
    const events = [
      event(3, "step_appended", tool),
      event(1, "step_appended", step("u", "提问")),
      event(2, "step_appended", { ...assistant, toolCallCount: 1 }),
    ];
    const { messages, gaps, integrity } = projectSession(events);
    expect(events.map((e) => e.seq)).toEqual([3, 1, 2]);
    expect(integrity.inputSorted).toBe(false);
    expect(messages.slice(1)).toEqual([
      { role: "user", content: "提问" },
      { role: "assistant", content: "答" },
      { role: "tool", content: "工具结果" },
    ]);
    const missing = gaps.filter((g) => g.class === "missing_field");
    expect(missing.find((g) => g.seq === 2)?.field).toBe("toolCallsJson");
    expect(missing.find((g) => g.seq === 3)?.field).toBe("toolCallId");
  });

  it("过长的缺号和坏因果链限制样本数，但不丢总数与截断信号", () => {
    const history = Array.from({ length: 55 }, (_, i) =>
      event(200 + i, "prompt_fingerprint", null, 0),
    );
    const { integrity, stats } = projectSession(history);
    expect(integrity.missingSeqTruncated).toBe(true);
    expect(integrity.missing).toHaveLength(100);
    expect(stats.causation).toMatchObject({
      invalid: 55,
      resolvedByHeuristic: 55,
      gapsTruncated: true,
    });
    expect(stats.gapsByClass.causation_invalid).toBe(50);
  });

  it("用审批单找回缺失的调用 ID；若与声明冲突则按声明渲染并标明冲突", () => {
    const denied = { status: "denied", body: { error: { text: "拒绝 B" } } };
    const result = { text: "42" };
    const { replies, gaps } = projectCalls(
      ["a", "b"],
      [
        pending(2, "a", "A"),
        pending(3, "b", "B"),
        event(4, decided, { approvalKey: "B", status: "denied" }, 3),
        event(5, changed, denied, 4),
        event(6, changed, { toolCallId: "a", ...ok, body: { result } }, 4),
      ],
    );
    expect(replies).toEqual([
      ["a", "【工具结果（重放）】42"],
      ["b", "【调用未成功】状态 denied：拒绝 B"],
    ]);
    expect(gaps.filter((g) => g.class === "causation_mismatch")).toEqual([
      expect.objectContaining({ seq: 6, field: "toolCallId" }),
    ]);
  });

  it("跨单消费、错误前驱和终态假边不能变成可信配对，未知事件单独记账", () => {
    const { stats, gaps, replies } = projectCalls(
      ["a"],
      [
        pending(2, "a", "A"),
        event(3, decided, { approvalKey: "A", status: "denied" }, 2),
        event(4, decided, { approvalKey: "B", status: "consumed" }, 3),
        event(5, "prompt_fingerprint", null, 2),
        event(6, "session_finished", null, 3),
        event(7, "future_event", null, 3),
      ],
    );
    expect(replies).toEqual([
      ["a", expect.stringContaining("审批单 A 已被 管理员 拒绝")],
    ]);
    expect(
      gaps.filter((g) => g.class === "causation_mismatch").map((g) => g.seq),
    ).toEqual([4, 5, 6]);
    expect(stats.causation).toMatchObject({
      resolvedByHeuristic: 2,
      mismatched: 3,
    });
    expect(stats.gapsByClass.unknown_event).toBe(1);
  });

  it("审批号缺失或决定无效时不宣称已执行，无从归属的迁移不能覆盖其他调用", () => {
    const { replies, gaps, stats } = projectCalls(
      ["a", "b"],
      [
        pending(2, "a"),
        pending(3, "b", "B"),
        event(4, decided, null, 2),
        event(5, changed, { status: "ok" }, 4),
        event(6, decided, { approvalKey: "B" }, 3),
      ],
    );
    const waiting = expect.stringContaining("【等待人工审批】该调用需人工审批");
    expect(replies).toEqual([
      ["a", waiting],
      ["b", waiting],
    ]);
    expect(stats.byKind.__unkeyed_tool_call_events).toBe(1);
    expect(gaps.find((g) => g.class === "missing_field")?.field).toBe(
      "approvalKey",
    );
    expect(stats.gapsByClass.semantics_diverged).toBe(1);
  });

  it.each([
    ['{"truncated":true,"full":"完整"}', "【工具结果（重放）】完整"],
    [
      '{"truncated":true,"preview":"前缀","sha256":"abc"}',
      "【工具结果（重放·仅预览）】前缀\n（原结果超过 32KB 存储上限，仅保留预览与 sha256=abc",
    ],
    [
      '{"truncated":true}',
      "【工具结果（重放·仅预览）】\n（原结果超过 32KB 存储上限，仅保留预览与 sha256=n/a",
    ],
    ["[UNSERIALIZABLE]", "【工具结果（重放）】[UNSERIALIZABLE]"],
  ])("事件结果 %s 还原存储形态，不读已覆盖的台账", (text, expected) => {
    const payload = { toolCallId: "a", ...ok, body: { result: { text } } };
    const { replies } = projectCalls(["a"], [event(2, changed, payload)], {
      a: { result: { stale: true } },
    });
    expect(replies).toEqual([["a", expect.stringContaining(expected)]]);
  });

  it("结果和错误的截断前缀不冒充全文，旧信封缺字节数时按 UTF-8 计算", () => {
    const result = { text: "{}", truncated: true };
    const error = { text: "错", truncated: true };
    const success = { ...ok, resultTruncated: true, body: { result } };
    const { replies, stats } = projectCalls(
      ["a", "b"],
      [
        event(2, changed, { toolCallId: "a", ...success }),
        event(3, changed, {
          toolCallId: "b",
          status: "failed",
          body: { error },
        }),
      ],
    );
    expect(replies).toEqual([
      [
        "a",
        expect.stringContaining("{}…（原结果已截断）（已截断，原文 2 字节"),
      ],
      ["b", expect.stringContaining("状态 failed：错（已截断，原文 3 字节")],
    ]);
    expect(stats.bodyResolution.truncated).toBe(2);
  });
});
