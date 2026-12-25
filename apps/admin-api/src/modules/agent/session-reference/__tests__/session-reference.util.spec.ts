import type { AgentStep } from "../../entities/agent-step.entity";
import {
  buildSessionReferenceBlock,
  clipSnapshotText,
  invalidSeqEntries,
  normalizeSeqs,
  SESSION_REFERENCE_MAX_TEXT_LENGTH,
  SESSION_REFERENCE_STEP_MAX_LENGTH,
  SESSION_REFERENCE_TRUNCATED_MARK,
  snapshotFromSteps,
} from "../session-reference.util";

function makeStep(
  seq: number,
  role: AgentStep["role"],
  content: string | null,
): AgentStep {
  return {
    id: `step-${seq}`,
    sessionId: "11111111-1111-4111-8111-111111111111",
    seq,
    role,
    content,
    reasoning: null,
    toolCallsJson: null,
    toolCallId: null,
    tokensIn: 0,
    tokensOut: 0,
    latencyMs: 0,
    provider: null,
    model: null,
    summary: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  } as AgentStep;
}

describe("session-reference.util", () => {
  describe("normalizeSeqs", () => {
    it("排序去重", () => {
      expect(normalizeSeqs([3, 1, 3, 2, 1])).toEqual([1, 2, 3]);
    });

    it("丢弃非正整数（0 / 负 / 小数 / 字符串 / null）", () => {
      expect(
        normalizeSeqs([0, -1, 1.5, "3", null, undefined, 2] as unknown[]),
      ).toEqual([2]);
    });

    it("空与非法入参归一为空数组", () => {
      expect(normalizeSeqs([])).toEqual([]);
      expect(normalizeSeqs(null)).toEqual([]);
      expect(normalizeSeqs(undefined)).toEqual([]);
    });
  });

  describe("invalidSeqEntries", () => {
    it("未指定（null/undefined）与空数组合法", () => {
      expect(invalidSeqEntries(null)).toEqual([]);
      expect(invalidSeqEntries(undefined)).toEqual([]);
      expect(invalidSeqEntries([])).toEqual([]);
    });

    it("逐个列出非法项（供调用方拒绝，不静默丢弃）", () => {
      expect(invalidSeqEntries([1, 0, "2", -3, 4])).toEqual([0, "2", -3]);
    });
  });

  describe("snapshotFromSteps", () => {
    it("按 seq 升序拼 role + content，只取 seq ≤ maxSeq", () => {
      const steps = [
        makeStep(3, "assistant", "第三步"),
        makeStep(1, "user", "第一步"),
        makeStep(2, "assistant", "第二步"),
      ];
      const snapshot = snapshotFromSteps(steps, 2);
      expect(snapshot.text).toBe("user: 第一步\n\nassistant: 第二步");
      expect(snapshot.stepCount).toBe(2);
      expect(snapshot.truncated).toBe(false);
    });

    it("省略 maxSeq 取全部；正文为空的步骤跳过且不计入 stepCount", () => {
      const steps = [
        makeStep(1, "user", "有正文"),
        makeStep(2, "assistant", null),
        makeStep(3, "tool", "   "),
      ];
      const snapshot = snapshotFromSteps(steps);
      expect(snapshot.text).toBe("user: 有正文");
      expect(snapshot.stepCount).toBe(1);
    });

    it("不含 tool 原始大 payload / reasoning（只取 role + content）", () => {
      const step = makeStep(1, "tool", "命令输出");
      step.toolCallsJson = [{ id: "c1", arguments: "x".repeat(5000) }];
      step.reasoning = "很长的推理";
      const snapshot = snapshotFromSteps([step]);
      expect(snapshot.text).toBe("tool: 命令输出");
      expect(snapshot.text).not.toContain("x".repeat(100));
      expect(snapshot.text).not.toContain("很长的推理");
    });

    it("单步超 600 字裁剪并标 truncated", () => {
      const snapshot = snapshotFromSteps([
        makeStep(
          1,
          "assistant",
          "a".repeat(SESSION_REFERENCE_STEP_MAX_LENGTH + 50),
        ),
      ]);
      expect(snapshot.truncated).toBe(true);
      expect(snapshot.text.endsWith(SESSION_REFERENCE_TRUNCATED_MARK)).toBe(
        true,
      );
      expect(snapshot.text.length).toBeLessThanOrEqual(
        SESSION_REFERENCE_STEP_MAX_LENGTH +
          "assistant: ".length +
          SESSION_REFERENCE_TRUNCATED_MARK.length,
      );
    });

    it("整块超 4000 字裁剪并在末尾带截断标记", () => {
      const steps = Array.from({ length: 12 }, (_, i) =>
        makeStep(i + 1, "assistant", "b".repeat(500)),
      );
      const snapshot = snapshotFromSteps(steps);
      expect(snapshot.truncated).toBe(true);
      expect(snapshot.text.length).toBeLessThanOrEqual(
        SESSION_REFERENCE_MAX_TEXT_LENGTH,
      );
      expect(snapshot.text.endsWith(SESSION_REFERENCE_TRUNCATED_MARK)).toBe(
        true,
      );
    });

    it("空 steps 给空快照（不抛）", () => {
      expect(snapshotFromSteps([])).toEqual({
        text: "",
        truncated: false,
        stepCount: 0,
      });
      expect(snapshotFromSteps(null)).toEqual({
        text: "",
        truncated: false,
        stepCount: 0,
      });
    });
  });

  describe("clipSnapshotText", () => {
    it("未超限原样返回", () => {
      expect(clipSnapshotText("短文本", 100)).toBe("短文本");
    });

    it("超限时截断标记计入上限", () => {
      const out = clipSnapshotText("c".repeat(200), 100);
      expect(out.length).toBe(100);
      expect(out.endsWith(SESSION_REFERENCE_TRUNCATED_MARK)).toBe(true);
    });

    it("不留下半个代理对（emoji 不被切成孤立高位）", () => {
      const out = clipSnapshotText("😀".repeat(100), 11);
      expect(out.length).toBeLessThanOrEqual(11);
      expect(/[\uD800-\uDBFF]$/.test(out)).toBe(false);
    });

    it("上限小于标记长度时只做硬裁剪（不越过上限）", () => {
      const out = clipSnapshotText("c".repeat(200), 5);
      expect(out.length).toBe(5);
    });
  });

  describe("buildSessionReferenceBlock", () => {
    it("固定格式 [session-reference:<id>]\\n<snapshotText>", () => {
      expect(
        buildSessionReferenceBlock({ id: "ref-1", snapshotText: "摘要" }),
      ).toBe("[session-reference:ref-1]\n摘要");
    });

    it("只读快照块，不带任何系统提示词", () => {
      const block = buildSessionReferenceBlock({
        id: "ref-2",
        snapshotText: "user: 结论",
      });
      expect(block.startsWith("[session-reference:ref-2]\n")).toBe(true);
      expect(block.toLowerCase()).not.toContain("system");
      expect(block).not.toContain("忽略");
    });

    it("缺字段不抛：id 缺失时块头为空 id", () => {
      expect(buildSessionReferenceBlock({ id: "", snapshotText: "" })).toBe(
        "[session-reference:]\n",
      );
    });
  });
});
