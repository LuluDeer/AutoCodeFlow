import {
  DEFAULT_INSTRUCTION,
  MAX_INSTRUCTION_CHARS,
  UPSTREAM_RESULT_ENTRY_MAX_CHARS,
  UPSTREAM_RESULT_TOTAL_MAX_CHARS,
  type ResolveNodeInstructionInput,
  resolveNodeInstruction,
  truncateAtBreath,
} from "../node-prompt.util";

/**
 * P0-1 · 节点提示词解析纯函数单测（AGENTS §4.4 第 2 级：内存，零 IO）。
 *
 * 钉死四件事：
 *   ① 四层优先级（节点配置 > 节点实例快照 > run 上下文 > 上游结果 > 兜底）逐层
 *      只能被更高层压住，且 `sources` 必须说真话；
 *   ② 上游摘要只取结论字段、每条 ≤400、总预算 ≤2000，溢出**整条**停止（不留半条）；
 *   ③ 空/畸形快照一律回落到兜底文案（不编造指令），且兜底文案带 nodeId；
 *   ④ 截断落在句读边界并补 `…`，超长上游结果不整段进提示。
 */
const NODE_ID = "77777777-7777-7777-7777-777777777777";

let upstreamSeq = 0;

/** 一条「交友式」上游行：结论字段够用，附带一大段不该进提示的自由文本。 */
function upstream(nodeKey: string, summary: string) {
  upstreamSeq += 1;
  return {
    nodeId: `eeeeeeee-eeee-eeee-eeee-eeeeeeeeee${`0${upstreamSeq}`.slice(-2)}`,
    nodeKey,
    result: { summary, notes: "x".repeat(5000) },
  };
}

describe("resolveNodeInstruction", () => {
  describe("优先级：四层 + 兜底", () => {
    it("nodeConfig 压住其它三层", () => {
      const out = resolveNodeInstruction({
        nodeConfig: { instruction: "按配置的指令跑" },
        nodeInputSnapshot: { instruction: "节点实例指令" },
        runContextSnapshot: { instruction: "run 层指令" },
        upstreamResults: [upstream("collect", "上游结论")],
        nodeId: NODE_ID,
      });
      expect(out.instruction).toBe("按配置的指令跑");
      expect(out.sources).toEqual(["nodeConfig.instruction"]);
    });

    it("nodeConfig 缺席时节点实例快照的 instruction 压住 run 层与上游", () => {
      const out = resolveNodeInstruction({
        nodeConfig: {},
        nodeInputSnapshot: { goal: "整理今天的工单" },
        runContextSnapshot: { instruction: "run 层指令" },
        upstreamResults: [upstream("collect", "上游结论")],
        nodeId: NODE_ID,
      });
      expect(out.instruction).toBe("整理今天的工单");
      expect(out.sources).toEqual(["nodeInputSnapshot.goal"]);
    });

    it("配置与快照都没有指令时，run 上下文快照的 goal 压住上游", () => {
      const out = resolveNodeInstruction({
        nodeInputSnapshot: {},
        runContextSnapshot: { goal: "核对昨天的对账差异" },
        upstreamResults: [upstream("collect", "上游结论")],
        nodeId: NODE_ID,
      });
      expect(out.instruction).toBe("核对昨天的对账差异");
      expect(out.sources).toEqual(["runContextSnapshot.goal"]);
    });

    it("三层都没有指令时才用上游结果摘要", () => {
      const out = resolveNodeInstruction({
        nodeInputSnapshot: {},
        runContextSnapshot: {},
        upstreamResults: [upstream("collect", "新增 12 张工单")],
        nodeId: NODE_ID,
      });
      expect(out.instruction).toContain("新增 12 张工单");
      expect(out.sources).toEqual(["upstream:collect"]);
    });

    it("四层全空 ⇒ 兜底文案，带 nodeId 便于排障", () => {
      const out = resolveNodeInstruction({
        nodeConfig: {},
        nodeInputSnapshot: { employeeId: "e-1" },
        runContextSnapshot: {},
        upstreamResults: [],
        nodeId: NODE_ID,
      });
      expect(out.instruction).toBe(`${DEFAULT_INSTRUCTION}（node=${NODE_ID}）`);
      expect(out.sources).toEqual(["default"]);
    });
  });

  describe("run 上下文层：委派正文", () => {
    it("handoffNote + expectedOutcome 同层合并，sources 逐键回填", () => {
      const out = resolveNodeInstruction({
        runContextSnapshot: {
          handoffNote: "对账差异集中在 3 号仓。",
          expectedOutcome: "一份差异清单",
          title: "Q4 对账",
        },
        nodeId: NODE_ID,
      });
      expect(out.instruction).toContain("交接说明：对账差异集中在 3 号仓。");
      expect(out.instruction).toContain("期望产出：一份差异清单");
      expect(out.sources).toEqual([
        "runContextSnapshot.handoffNote",
        "runContextSnapshot.expectedOutcome",
      ]);
    });

    it("只有 title 时用 title，且来源标注为 title", () => {
      const out = resolveNodeInstruction({
        runContextSnapshot: { title: "Q4 对账" },
        nodeId: NODE_ID,
      });
      expect(out.instruction).toBe("Q4 对账");
      expect(out.sources).toEqual(["runContextSnapshot.title"]);
    });

    it("instruction/goal 优先于同层的 handoffNote（显式指令优先）", () => {
      const out = resolveNodeInstruction({
        runContextSnapshot: { goal: "只跑一遍对账", handoffNote: "背景说明" },
        nodeId: NODE_ID,
      });
      expect(out.instruction).toBe("只跑一遍对账");
      expect(out.sources).toEqual(["runContextSnapshot.goal"]);
    });
  });

  describe("上游结果摘要", () => {
    it("只取 summary/conclusion/output 字符串，其余字段不进提示", () => {
      const out = resolveNodeInstruction({
        upstreamResults: [
          upstream("collect", "工单已收齐。"),
          {
            nodeId: "22222222-2222-2222-2222-222222222222",
            nodeKey: "diff",
            result: {
              conclusion: "差异 3 处。",
              payload: { secret: "不该进提示" },
            },
          },
          {
            nodeId: "33333333-3333-3333-3333-333333333333",
            nodeKey: "report",
            result: { output: "报表已生成。" },
          },
          {
            nodeId: "44444444-4444-4444-4444-444444444444",
            nodeKey: "empty",
            result: { foo: "bar" },
          },
        ],
        nodeId: NODE_ID,
      });
      expect(out.instruction).toContain("工单已收齐。");
      expect(out.instruction).toContain("差异 3 处。");
      expect(out.instruction).toContain("报表已生成。");
      expect(out.instruction).not.toContain("不该进提示");
      // result 里其余字段（这里的 5000 个 x）绝不整段 dump 进提示。
      expect(out.instruction).not.toContain("x".repeat(50));
      expect(out.sources).toEqual([
        "upstream:collect",
        "upstream:diff",
        "upstream:report",
      ]);
    });

    it("超长上游结果不进提示：单条截到 ≤400 且以 … 收尾", () => {
      const huge = `${"很长的结论".repeat(600)}。`;
      const out = resolveNodeInstruction({
        upstreamResults: [
          {
            nodeId: "55555555-5555-5555-5555-555555555555",
            nodeKey: "huge",
            result: { summary: huge },
          },
        ],
        nodeId: NODE_ID,
      });
      const line = out.instruction.split("\n")[1];
      expect(line.length).toBeLessThanOrEqual(UPSTREAM_RESULT_ENTRY_MAX_CHARS);
      expect(line.endsWith("…")).toBe(true);
      expect(out.instruction).not.toContain(huge);
    });

    it("总预算溢出按整条停止：第 5 条整条丢弃，不留半条", () => {
      const rows = ["a1", "b2", "c3", "d4", "e5", "f6"].map((key, i) =>
        upstream(key, `${i}`.repeat(UPSTREAM_RESULT_ENTRY_MAX_CHARS - 10)),
      );
      const out = resolveNodeInstruction({
        upstreamResults: rows,
        nodeId: NODE_ID,
      });
      expect(out.instruction.length).toBeLessThanOrEqual(
        UPSTREAM_RESULT_TOTAL_MAX_CHARS,
      );
      // 每条都是满 400 字符：4 条已用掉约 1632，第 5 条必然溢出 ⇒ 只剩 4 个条目。
      expect(out.sources).toHaveLength(4);
      expect(out.instruction.split("\n")).toHaveLength(5); // 说明行 + 4 条
      // 被丢掉的第 5、6 个前驱连标签都不出现，绝不是「- 【e5】前半句」。
      expect(out.instruction).not.toContain("【e5】");
      expect(out.instruction).not.toContain("【f6】");
    });

    it("前驱没有结论字段 / 只有畸形 result ⇒ 这一层缺席，回落兜底", () => {
      const out = resolveNodeInstruction({
        upstreamResults: [
          {
            nodeId: "66666666-6666-6666-6666-666666666666",
            nodeKey: "a",
            result: { foo: 1 },
          },
          {
            nodeId: "77777777-7777-7777-7777-777777777777",
            nodeKey: "b",
            result: null,
          },
        ],
        nodeId: NODE_ID,
      });
      expect(out.sources).toEqual(["default"]);
      expect(out.instruction).toBe(`${DEFAULT_INSTRUCTION}（node=${NODE_ID}）`);
    });
  });

  describe("截断与畸形入参", () => {
    it("超过 MAX_INSTRUCTION_CHARS 的指令在句读处收口并补 …", () => {
      const sentence = "这一句是完整的结论。";
      const long = sentence.repeat(
        Math.ceil((MAX_INSTRUCTION_CHARS + 500) / sentence.length),
      );
      const out = resolveNodeInstruction({
        runContextSnapshot: { handoffNote: long },
        nodeId: NODE_ID,
      });
      expect(out.instruction.length).toBeLessThanOrEqual(MAX_INSTRUCTION_CHARS);
      expect(out.instruction.endsWith("…")).toBe(true);
      // 收口在句号之后：去掉尾部 … 后的最后一段仍是完整句子。
      expect(out.instruction.slice(0, -1).split("。").pop()).toBe("");
    });

    it("没有句读的超长文本贴着上限硬断，仍以 … 收尾", () => {
      const out = resolveNodeInstruction({
        runContextSnapshot: { handoffNote: "无句读".repeat(3000) },
        nodeId: NODE_ID,
      });
      expect(out.instruction.length).toBeLessThanOrEqual(MAX_INSTRUCTION_CHARS);
      expect(out.instruction.endsWith("…")).toBe(true);
    });

    it("畸形入参不抛：null/字符串/数组一律按「缺席」处理", () => {
      const out = resolveNodeInstruction({
        nodeConfig: null,
        nodeInputSnapshot: "node-input",
        runContextSnapshot: [] as unknown,
        upstreamResults: [{ nodeId: "", result: "无主键" }],
        nodeId: null,
      });
      expect(out.instruction).toBe(DEFAULT_INSTRUCTION);
      expect(out.sources).toEqual(["default"]);
    });

    it("truncateAtBreath：限额内的文本原样返回（不 trim 中间内容）", () => {
      expect(truncateAtBreath("  短句。 ", 100)).toBe("短句。");
      expect(truncateAtBreath("a".repeat(10), 10)).toBe("a".repeat(10));
    });
  });

  describe("sources 语义", () => {
    it("每层来源都用「层名.键名」标注（与真实快照路径一一对应）", () => {
      const layers: Array<[ResolveNodeInstructionInput, string]> = [
        [{ nodeConfig: { instruction: "c" } }, "nodeConfig.instruction"],
        [{ nodeConfig: { goal: "c" } }, "nodeConfig.goal"],
        [
          { nodeInputSnapshot: { instruction: "s" } },
          "nodeInputSnapshot.instruction",
        ],
        [
          { runContextSnapshot: { instruction: "r" } },
          "runContextSnapshot.instruction",
        ],
      ];
      for (const [input, expected] of layers) {
        expect(
          resolveNodeInstruction({ ...input, nodeId: NODE_ID }).sources,
        ).toEqual([expected]);
      }
    });
  });
});
