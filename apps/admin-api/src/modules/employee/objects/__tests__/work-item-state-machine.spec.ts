import {
  WORK_ITEM_TRANSITIONS,
  assertWorkItemTransition,
  canTransitionWorkItem,
  isTerminalWorkItemState,
  requiresSla,
} from "../work-item-state-machine";
import type { WorkItemState } from "../entities/work-item.entity";

/**
 * 任务书 §3.3 状态机的逐条冻结断言：非法迁移必须 409（服务层
 * `WORK_ITEM_STATE_INVALID`），终态不可再迁。
 */
describe("work-item-state-machine（§3.3）", () => {
  const ALL: WorkItemState[] = [
    "created",
    "assigned",
    "running",
    "blocked",
    "escalated",
    "done",
    "failed",
    "cancelled",
  ];

  it("迁移表逐字等于 §3.3", () => {
    expect(WORK_ITEM_TRANSITIONS).toEqual({
      created: ["assigned", "cancelled"],
      assigned: ["running", "cancelled"],
      running: ["blocked", "escalated", "done", "failed"],
      blocked: ["running", "cancelled"],
      escalated: ["running", "cancelled"],
      failed: ["assigned", "cancelled"],
      done: [],
      cancelled: [],
    });
  });

  it("合法迁移全部放行", () => {
    for (const from of ALL) {
      for (const to of WORK_ITEM_TRANSITIONS[from]) {
        expect(canTransitionWorkItem(from, to)).toBe(true);
        expect(() => assertWorkItemTransition(from, to)).not.toThrow();
      }
    }
  });

  it("非法迁移抛 409 WORK_ITEM_STATE_INVALID（params 带 from/to）", () => {
    const invalid: Array<[WorkItemState, WorkItemState]> = [
      ["created", "running"],
      ["created", "done"],
      ["assigned", "blocked"],
      ["running", "assigned"],
      ["blocked", "done"],
      ["escalated", "failed"],
      ["failed", "running"],
      ["done", "running"],
      ["cancelled", "created"],
    ];
    for (const [from, to] of invalid) {
      expect(canTransitionWorkItem(from, to)).toBe(false);
      try {
        assertWorkItemTransition(from, to);
        throw new Error(`expected ${from} -> ${to} to throw`);
      } catch (err: any) {
        expect(err?.errorCode).toBe("WORK_ITEM_STATE_INVALID");
        expect(err?.params).toEqual({ from, to });
        expect(err?.getStatus?.()).toBe(409);
      }
    }
  });

  it("done / cancelled 是终态；其余状态非终态", () => {
    expect(isTerminalWorkItemState("done")).toBe(true);
    expect(isTerminalWorkItemState("cancelled")).toBe(true);
    for (const state of ALL.filter((s) => s !== "done" && s !== "cancelled")) {
      expect(isTerminalWorkItemState(state)).toBe(false);
    }
  });

  it("只有 blocked / escalated 要求 slaAt", () => {
    expect(requiresSla("blocked")).toBe(true);
    expect(requiresSla("escalated")).toBe(true);
    for (const state of ALL.filter(
      (s) => s !== "blocked" && s !== "escalated",
    )) {
      expect(requiresSla(state)).toBe(false);
    }
  });
});
