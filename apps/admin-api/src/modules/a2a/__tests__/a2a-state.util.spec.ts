/**
 * A2A 对外状态的**派生规则**单测（AGENTS §4.4 第 2 级：单测/内存替身）。
 *
 * 钉住三件事：
 *  1. 八态词表**不被压扁**：blocked / escalated 必须原样对外；
 *  2. 会话侧只覆盖「工作项没做主」的状态（终态/失败/在等 由工作项说了算）；
 *  3. waiting_input → escalated、budget_exceeded → failed、aborted → cancelled。
 */
import {
  A2A_TASK_STATES,
  deriveA2aState,
  isTerminalA2aState,
} from "../a2a-state.util";
import type { WorkItemState } from "../../employee/objects/entities/work-item.entity";

describe("a2a-state.util · 对外状态派生", () => {
  it("词表就是 work_item 的八态（顺序固定，供卡片逐条输出）", () => {
    expect(A2A_TASK_STATES).toEqual([
      "created",
      "assigned",
      "running",
      "blocked",
      "escalated",
      "done",
      "failed",
      "cancelled",
    ]);
  });

  it.each([
    ["created", null, "created"],
    ["created", "pending", "assigned"],
    ["assigned", "running", "running"],
    ["running", "succeeded", "done"],
    ["running", "failed", "failed"],
    ["running", "aborted", "cancelled"],
    ["assigned", "waiting_input", "escalated"],
    ["running", "budget_exceeded", "failed"],
  ] as [WorkItemState, string | null, string][])(
    "工作项 %s + 会话 %s ⇒ %s",
    (workItemState, sessionStatus, expected) => {
      const view = deriveA2aState({ workItemState, sessionStatus });
      expect(view.state).toBe(expected);
    },
  );

  it.each([
    "done",
    "cancelled",
    "blocked",
    "escalated",
    "failed",
  ] as WorkItemState[])(
    "工作项 %s 由工作项做主：会话迟到的状态不得翻案",
    (state) => {
      const view = deriveA2aState({
        workItemState: state,
        sessionStatus: "succeeded",
      });
      expect(view.state).toBe(state);
    },
  );

  it("waiting_input ⇒ escalated 且带原因 waiting_human_approval（红档不是错误）", () => {
    const view = deriveA2aState({
      workItemState: "running",
      sessionStatus: "waiting_input",
    });
    expect(view).toEqual({
      state: "escalated",
      stateReason: "waiting_human_approval",
      terminal: false,
    });
  });

  it("失败码优先于一切：派发就没成功 ⇒ failed 且终态", () => {
    const view = deriveA2aState({
      workItemState: "created",
      sessionStatus: null,
      failureCode: "dispatch_failed:EMPLOYEE_GRANT_MISSING",
    });
    expect(view.state).toBe("failed");
    expect(view.stateReason).toBe("dispatch_failed:EMPLOYEE_GRANT_MISSING");
    expect(view.terminal).toBe(true);
  });

  it("未知会话状态视为「还没跑」，退回工作项状态而不是猜", () => {
    const view = deriveA2aState({
      workItemState: "assigned",
      sessionStatus: "some-future-status",
    });
    expect(view.state).toBe("assigned");
  });

  it("终态集合是 done / failed / cancelled（failed 对外即结论，不自愈重试）", () => {
    expect(isTerminalA2aState("done")).toBe(true);
    expect(isTerminalA2aState("failed")).toBe(true);
    expect(isTerminalA2aState("cancelled")).toBe(true);
    expect(isTerminalA2aState("escalated")).toBe(false);
    expect(isTerminalA2aState("running")).toBe(false);
  });
});
