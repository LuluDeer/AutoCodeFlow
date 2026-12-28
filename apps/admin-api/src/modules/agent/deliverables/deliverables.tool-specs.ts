import type { AgentToolSpec } from "../tools/tool-registry";
import {
  DELIVERABLES_MAX_FILES,
  DELIVERABLES_MAX_PATH_LENGTH,
} from "./deliverables.util";

/**
 * Wave 21（w21-deliverables）：`present` 工具的静态规格（供 lead 接入
 * `tool-registry.ts` 的 ALL_AGENT_TOOL_SPECS / binder）。
 *
 * 本文件只导出常量，不改工具注册表与 binder。
 * 会话身份只来自工具上下文（ctx.sessionId），参数里不接受 sessionId。
 */
export const PRESENT_TOOL_SPEC: AgentToolSpec = {
  name: "present",
  description:
    "Declare files from this turn as deliverables for the user to review. Call once with every file you deliver. Paths are relative to the session working directory (or absolute), normalized to slash-separated form, and must not escape the workspace with '..'. Duplicate paths collapse; at most 200 files are kept per turn. Returns the turn's deliverable summary.",
  parameters: {
    type: "object",
    properties: {
      files: {
        type: "array",
        minItems: 1,
        maxItems: DELIVERABLES_MAX_FILES,
        description:
          "Files to declare as deliverables for this turn. Each item is a path plus an optional short display label.",
        items: {
          type: "object",
          properties: {
            path: {
              type: "string",
              maxLength: DELIVERABLES_MAX_PATH_LENGTH,
              description:
                "File path relative to the session working directory, or an absolute path",
            },
            display: {
              type: "string",
              maxLength: 512,
              description: "Optional short label shown to the user",
            },
          },
          required: ["path"],
          additionalProperties: false,
        },
      },
    },
    required: ["files"],
    additionalProperties: false,
  },
  freeTextFields: ["files"],
  tier: "write",
  effectBound: "call",
  resourceKind: "none",
};

export const DELIVERABLES_TOOL_SPECS: readonly AgentToolSpec[] = [
  PRESENT_TOOL_SPEC,
];
