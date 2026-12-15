import {
  NODE_LEASE_RENEW_WINDOW_MS,
  ORCH_NODE_RECONCILE_LIMIT_DEFAULT,
  ORCH_NODE_RECONCILE_LIMIT_MAX,
  asText,
  capabilityKeysOf,
  checkpointKindFor,
  cursorApprovalKey,
  employeeCapabilitySet,
  mapSessionTerminal,
  narrowSessionCapabilities,
  needsLeaseRenewal,
  resolveNodeBudgetAmount,
  resolveNodeReconcileGraceMs,
  resolveNodeReconcileLimit,
  tokenOf,
  tokensEqual,
} from "../transport-support.util";

/**
 * P4-D 传输层纯函数单测（AGENTS §4.4 第 2 级：内存，无 IO）。
 *
 * 只钉三件在真实事故里最容易写错的事：fencing token 的比较口径、会话终态到
 * 节点终态的映射（含 error_code 归因）、以及会话级 S 的收窄（未声明 ≠ 畸形，
 * 前者不收窄、后者必须 fail-closed 成空集）。
 */
describe("transport-support.util", () => {
  describe("fencing token", () => {
    it("bigint 字符串按 BigInt 比较，超过 2^53 不失真", () => {
      expect(tokensEqual("9007199254740993", "9007199254740993")).toBe(true);
      expect(tokensEqual("9007199254740993", "9007199254740992")).toBe(false);
    });

    it("非法 token（0 / 负数 / 非数字 / 空串）一律 fail-closed", () => {
      expect(tokenOf(0)).toBeNull();
      expect(tokenOf(-1)).toBeNull();
      expect(tokenOf("0")).toBeNull();
      expect(tokenOf("1.5")).toBeNull();
      expect(tokenOf("")).toBeNull();
      expect(tokenOf("abc")).toBeNull();
      expect(tokensEqual(undefined, 1)).toBe(false);
      expect(tokensEqual(1, null)).toBe(false);
    });

    it("兼容 number / bigint / 数字字符串三种形态", () => {
      expect(tokenOf(7)).toBe(7n);
      expect(tokenOf(7n)).toBe(7n);
      expect(tokenOf(" 7 ")).toBe(7n);
    });
  });

  describe("会话终态 → 节点终态", () => {
    it("succeeded 落 succeeded 且无 error_code", () => {
      expect(mapSessionTerminal("succeeded")).toEqual({
        nodeState: "succeeded",
        agentRunState: "succeeded",
        errorCode: null,
      });
    });

    it("failed / budget_exceeded / aborted 都落 failed 但 error_code 可区分", () => {
      expect(mapSessionTerminal("failed")?.errorCode).toBe(
        "AGENT_SESSION_FAILED",
      );
      expect(mapSessionTerminal("budget_exceeded")?.errorCode).toBe(
        "AGENT_BUDGET_EXCEEDED",
      );
      expect(mapSessionTerminal("aborted")?.errorCode).toBe(
        "AGENT_SESSION_ABORTED",
      );
      for (const status of ["failed", "budget_exceeded", "aborted"]) {
        expect(mapSessionTerminal(status)?.nodeState).toBe("failed");
      }
    });

    it("非终态（running / pending / waiting_input）不映射", () => {
      expect(mapSessionTerminal("running")).toBeNull();
      expect(mapSessionTerminal("pending")).toBeNull();
      expect(mapSessionTerminal("waiting_input")).toBeNull();
      expect(mapSessionTerminal(undefined)).toBeNull();
    });

    it("检查点种类只有 node_done / node_failed 两种", () => {
      expect(checkpointKindFor("succeeded")).toBe("node_done");
      expect(checkpointKindFor("failed")).toBe("node_failed");
      expect(checkpointKindFor("cancelled")).toBe("node_failed");
    });
  });

  describe("会话级 S（授权快照 ∩ 版本能力集）", () => {
    const employeeSet = ["notify.send", "task.read", "task.write"];

    it("未声明（null / {} ）= 不收窄 ⇒ S = E", () => {
      expect(capabilityKeysOf(null)).toBe("unset");
      expect(capabilityKeysOf({})).toBe("unset");
      expect(narrowSessionCapabilities("unset", employeeSet)).toEqual(
        employeeSet,
      );
    });

    it("显式键集合取交集（保序、去重）", () => {
      const view = capabilityKeysOf({
        capabilitySet: ["task.write", "notify.send", "task.write"],
      });
      expect(view).toEqual(["task.write", "notify.send"]);
      expect(narrowSessionCapabilities(view, employeeSet)).toEqual([
        "task.write",
        "notify.send",
      ]);
    });

    it("快照里出现版本没有的键 ⇒ 交集丢掉它（不升格）", () => {
      const view = capabilityKeysOf(["deploy.application", "task.read"]);
      expect(narrowSessionCapabilities(view, employeeSet)).toEqual([
        "task.read",
      ]);
    });

    it("畸形快照（非字符串元素 / 标量）⇒ 空集 fail-closed", () => {
      expect(capabilityKeysOf([1])).toBe("invalid");
      expect(capabilityKeysOf("task.read")).toBe("invalid");
      expect(narrowSessionCapabilities("invalid", employeeSet)).toEqual([]);
    });

    it("capability_subset 是 grant 行的列名，同样被识别", () => {
      expect(capabilityKeysOf({ capability_subset: ["task.read"] })).toEqual([
        "task.read",
      ]);
    });

    it("版本 capability_set 元素级消毒：非字符串丢弃、去重", () => {
      expect(employeeCapabilitySet(["a", "a", 3, "", " a "])).toEqual(["a"]);
      expect(employeeCapabilitySet(null)).toEqual([]);
    });
  });

  describe("预算结算量", () => {
    it("fork 分支只结算自己那一片（forkBudgetRu）", () => {
      expect(resolveNodeBudgetAmount({ forkBudgetRu: "2.5000" }, "9")).toBe(
        "2.5000",
      );
    });

    it("没有切片时退回 allocation 的 reserved 全额", () => {
      expect(resolveNodeBudgetAmount({}, "9.0000")).toBe("9.0000");
      expect(resolveNodeBudgetAmount(null, "9.0000")).toBe("9.0000");
    });

    it("两者都非法 ⇒ null（一律不动预算）", () => {
      expect(resolveNodeBudgetAmount({ forkBudgetRu: "0" }, "0")).toBeNull();
      expect(resolveNodeBudgetAmount({ forkBudgetRu: "abc" }, null)).toBeNull();
      expect(
        resolveNodeBudgetAmount({ forkBudgetRu: "1.23456" }, "0"),
      ).toBeNull();
    });
  });

  describe("扫描参数与续租窗口", () => {
    it("limit 越界回落默认 / 夹到硬上限", () => {
      expect(resolveNodeReconcileLimit({})).toBe(
        ORCH_NODE_RECONCILE_LIMIT_DEFAULT,
      );
      expect(resolveNodeReconcileLimit({ limit: 0 })).toBe(
        ORCH_NODE_RECONCILE_LIMIT_DEFAULT,
      );
      expect(resolveNodeReconcileLimit({ limit: 1.5 })).toBe(
        ORCH_NODE_RECONCILE_LIMIT_DEFAULT,
      );
      expect(resolveNodeReconcileLimit({ limit: 10_000 })).toBe(
        ORCH_NODE_RECONCILE_LIMIT_MAX,
      );
      expect(resolveNodeReconcileLimit({ limit: 7 })).toBe(7);
    });

    it("宽限允许 0（测试用「立刻判死」），负数回落默认", () => {
      expect(resolveNodeReconcileGraceMs({ graceMs: 0 })).toBe(0);
      expect(resolveNodeReconcileGraceMs({ graceMs: -1 })).toBeGreaterThan(0);
      expect(resolveNodeReconcileGraceMs({})).toBeGreaterThan(0);
    });

    it("剩余 TTL 低于半周期才续租；未知按需要续", () => {
      const now = new Date("2026-12-15T00:00:00.000Z");
      const half = NODE_LEASE_RENEW_WINDOW_MS;
      expect(
        needsLeaseRenewal(new Date(now.getTime() + half + 1000), now),
      ).toBe(false);
      expect(
        needsLeaseRenewal(new Date(now.getTime() + half - 1000), now),
      ).toBe(true);
      expect(needsLeaseRenewal(null, now)).toBe(true);
      expect(needsLeaseRenewal("not-a-date", now)).toBe(true);
    });
  });

  describe("杂项", () => {
    it("asText 只接受非空字符串", () => {
      expect(asText(" x ")).toBe("x");
      expect(asText("   ")).toBeNull();
      expect(asText(1)).toBeNull();
      expect(asText(undefined)).toBeNull();
    });

    it("cursorApprovalKey 只读 approvalKey", () => {
      expect(cursorApprovalKey({ approvalKey: "k1" })).toBe("k1");
      expect(cursorApprovalKey({})).toBeNull();
      expect(cursorApprovalKey(null)).toBeNull();
    });
  });
});
