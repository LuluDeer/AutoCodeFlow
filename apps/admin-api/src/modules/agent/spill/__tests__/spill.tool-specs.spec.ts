/**
 * Wave 21（w21-spill）· read_spill 工具静态规格（不接线）。
 */
import { ALL_AGENT_TOOL_SPECS } from "../../tools/tool-registry";
import {
  READ_SPILL_TOOL_SPEC,
  READ_SPILL_TOOL_SPECS,
} from "../spill.tool-specs";

describe("READ_SPILL_TOOL_SPEC", () => {
  it("name=read_spill、只读且必填 locator", () => {
    expect(READ_SPILL_TOOL_SPEC.name).toBe("read_spill");
    expect(READ_SPILL_TOOL_SPEC.tier).toBe("read");
    expect(READ_SPILL_TOOL_SPEC.effectBound).toBe("call");
    expect(READ_SPILL_TOOL_SPEC.resourceKind).toBe("none");
    expect(READ_SPILL_TOOL_SPEC.parameters.required).toEqual(["locator"]);
    expect(READ_SPILL_TOOL_SPECS).toEqual([READ_SPILL_TOOL_SPEC]);
  });

  it("本切片不接线：ALL_AGENT_TOOL_SPECS 里还没有 read_spill", () => {
    expect(
      ALL_AGENT_TOOL_SPECS.some((spec) => spec.name === "read_spill"),
    ).toBe(false);
  });
});
