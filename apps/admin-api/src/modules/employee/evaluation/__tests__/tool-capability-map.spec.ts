/**
 * R287-A · `resolveToolCapability` 纯函数单测。
 *
 * 三条硬判据：① read tier 不要求能力；② 已登记写工具按 `Capability.key` 映射；
 * ③ **未登记工具 fail-closed**（不是按工具名放行）。另加一条「白名单覆盖」断言：
 * `SESSION_TOOL_ALLOWLIST.employee_run` 的每一个非只读工具都必须在映射表里——
 * 白名单未来新增写/外发工具而忘记登记时，这条会立刻红，不必等运行期 deny。
 */
import { mappedToolNames, resolveToolCapability } from "../tool-capability-map";
import {
  AGENT_TOOL_BY_NAME,
  SESSION_TOOL_ALLOWLIST,
} from "../../../agent/tools/tool-registry";

describe("employee_run 工具 → 能力 key 映射（纯函数）", () => {
  it("① read tier 一律 not-required（即使工具名是写工具名也不查表）", () => {
    expect(resolveToolCapability("get_task", "read")).toEqual({
      status: "not-required",
    });
    expect(resolveToolCapability("notify.send", "read")).toEqual({
      status: "not-required",
    });
  });

  it("② notify.send 映射到能力注册表的同名 key", () => {
    expect(resolveToolCapability("notify.send", "write")).toEqual({
      status: "mapped",
      capabilityKey: "notify.send",
    });
    expect(resolveToolCapability(" notify.send ", "dangerous")).toEqual({
      status: "mapped",
      capabilityKey: "notify.send",
    });
  });

  it("③ 未登记写/危险工具 → unmapped（fail-closed，不按工具名推导能力）", () => {
    expect(resolveToolCapability("deploy_app", "write")).toEqual({
      status: "unmapped",
    });
    expect(resolveToolCapability("brand_new_tool", "dangerous")).toEqual({
      status: "unmapped",
    });
    expect(resolveToolCapability("", "write")).toEqual({ status: "unmapped" });
    expect(resolveToolCapability("   ", "write")).toEqual({
      status: "unmapped",
    });
  });

  it("④ 白名单覆盖：employee_run 的每个非只读工具都有映射，且 key 命中注册表规格语义", () => {
    const allowed = SESSION_TOOL_ALLOWLIST.employee_run ?? [];
    const writeTools = allowed.filter((name) => {
      const spec = AGENT_TOOL_BY_NAME.get(name);
      return spec && spec.tier !== "read";
    });
    expect(writeTools.length).toBeGreaterThan(0);
    for (const name of writeTools) {
      expect(mappedToolNames()).toContain(name);
      expect(resolveToolCapability(name, "write")).toMatchObject({
        status: "mapped",
      });
    }
  });
});
