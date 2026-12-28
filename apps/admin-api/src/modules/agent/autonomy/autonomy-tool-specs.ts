import type { AgentToolSpec } from "../tools/tool-registry";

/**
 * W3-3：会话内子代理工具的静态规格。
 *
 * 执行 handler 在 `tool-binder.service.ts`（ModuleRef 惰性取 AgentSubagentService）。
 * 父会话身份只来自工具上下文（ctx.sessionId），参数里不接受 parentSessionId。
 */
export const AUTONOMY_TOOL_SPECS: readonly AgentToolSpec[] = [
  {
    name: "spawn_subagent",
    description:
      "Spawn a sub-agent session under the current session to handle a focused task. The child inherits the parent's owner, scope and budget (budget can only be narrower, never wider); nesting is capped at 2 levels. When the child reaches a terminal state it automatically announces back to the parent: use announceMode='each' (default) for immediate push notification, or announceMode='barrier' with a shared batchId UUID to merge all siblings into one handoff report once the entire batch finishes. Returns the child session id and initial status. Do not pass a parent session id: the parent is always the current session.",
    parameters: {
      type: "object",
      properties: {
        task: {
          type: "string",
          maxLength: 4000,
          description: "The task instruction for the sub-agent (1..4000 chars)",
        },
        label: {
          type: "string",
          maxLength: 128,
          description:
            "Optional human-readable label / title for the child session",
        },
        announceMode: {
          type: "string",
          enum: ["each", "barrier"],
          description:
            "Completion announce mode: 'each' (default, push immediately on terminal state) or 'barrier' (hold until all siblings sharing batchId finish, then deliver one merged report)",
        },
        batchId: {
          type: "string",
          format: "uuid",
          description:
            "Optional UUID grouping parallel sub-agents into one batch (required when announceMode is 'barrier')",
        },
      },
      required: ["task"],
      additionalProperties: false,
    },
    freeTextFields: ["task"],
    tier: "write",
    effectBound: "persisted",
    resourceKind: "none",
  },
  {
    name: "control_subagent",
    description:
      "Control a sub-agent spawned by the current session. action: list (children of the current session), status (summary by childSessionId), send_message (append an instruction), stop (abort the sub-agent), read_result (last assistant answer), wait (wait for the child to reach a terminal state or timeoutMs), wait_all (wait for all direct children of the current session). Only children whose parent is the current session are accessible; childSessionId is ignored for list and wait_all.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "list",
            "status",
            "send_message",
            "stop",
            "read_result",
            "wait",
            "wait_all",
          ],
          description: "Control action",
        },
        childSessionId: {
          type: "string",
          format: "uuid",
          description: "Child session id (required except for list)",
        },
        message: {
          type: "string",
          maxLength: 4000,
          description: "Message text (required for send_message)",
        },
        timeoutMs: {
          type: "integer",
          minimum: 1000,
          maximum: 120000,
          description:
            "Maximum wait time in milliseconds for wait / wait_all (default 30000, max 120000)",
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
    freeTextFields: ["message"],
    tier: "write",
    effectBound: "call",
    resourceKind: "none",
  },
];
