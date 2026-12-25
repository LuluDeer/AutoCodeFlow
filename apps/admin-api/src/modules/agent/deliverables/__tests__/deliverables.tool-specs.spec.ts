import {
  DELIVERABLES_TOOL_SPECS,
  PRESENT_TOOL_SPEC,
} from "../deliverables.tool-specs";

describe("deliverables.tool-specs · PRESENT_TOOL_SPEC", () => {
  it("name=present，files 必填且 <=200，路径不带 sessionId 参数", () => {
    expect(PRESENT_TOOL_SPEC.name).toBe("present");
    expect(PRESENT_TOOL_SPEC.tier).toBe("write");
    expect(PRESENT_TOOL_SPEC.effectBound).toBe("call");
    expect(PRESENT_TOOL_SPEC.resourceKind).toBe("none");
    expect(DELIVERABLES_TOOL_SPECS).toContain(PRESENT_TOOL_SPEC);

    const params = PRESENT_TOOL_SPEC.parameters as {
      required: string[];
      additionalProperties: boolean;
      properties: {
        files: {
          maxItems: number;
          items: {
            required: string[];
            properties: Record<string, unknown>;
          };
        };
      };
    };
    expect(params.required).toEqual(["files"]);
    expect(params.additionalProperties).toBe(false);
    expect(params.properties.files.maxItems).toBe(200);
    expect(params.properties.files.items.required).toEqual(["path"]);
    expect(Object.keys(params.properties.files.items.properties)).toEqual([
      "path",
      "display",
    ]);
    expect(JSON.stringify(PRESENT_TOOL_SPEC)).not.toContain("sessionId");
  });
});
