import type { AgentToolSpec } from "../tools/tool-registry";
import { MIND_MAP_LIMITS, MIND_MAP_STATUSES } from "./mind-map.util";

/**
 * Wave 20（w20-mind-map）：`mind_map` 工具的静态规格（供 lead 接入
 * `tool-registry.ts` / `tool-binder.service.ts` 的 ALL_AGENT_TOOL_SPECS）。
 *
 * 本文件只导出常量，不改工具注册表与 binder。
 * 会话身份只来自工具上下文（ctx.sessionId），参数里不接受 sessionId。
 */
export const MIND_MAP_TOOL_SPECS: readonly AgentToolSpec[] = [
  {
    name: "mind_map",
    description:
      "Maintain the current session's exploration mind map. Apply an ordered batch of ops: set_goal {text} sets the goal; add_node {nodeKey,title,body?,kind?,parentKey?,status?} adds a node; link {fromKey,toKey,rel?} adds a directed edge; update_status {nodeKey,status} changes a node's status. Limits: 200 nodes / 400 edges per session; title<=200, body<=2000; nodeKey 1..64 chars of letters, digits and _ . : - . Links must not create a cycle. Returns the full graph {goal,nodes,edges}.",
    parameters: {
      type: "object",
      properties: {
        ops: {
          type: "array",
          maxItems: MIND_MAP_LIMITS.maxOps,
          description:
            "Ordered batch of mind map operations. Applied in order to the session's current graph.",
          items: {
            type: "object",
            properties: {
              op: {
                type: "string",
                enum: ["set_goal", "add_node", "link", "update_status"],
                description: "Operation type",
              },
              text: {
                type: "string",
                maxLength: MIND_MAP_LIMITS.maxGoalLength,
                description: "set_goal: the goal text",
              },
              nodeKey: {
                type: "string",
                maxLength: MIND_MAP_LIMITS.maxNodeKeyLength,
                description:
                  "add_node / update_status: node key (unique in session)",
              },
              title: {
                type: "string",
                maxLength: MIND_MAP_LIMITS.maxTitleLength,
                description: "add_node: node title",
              },
              body: {
                type: "string",
                maxLength: MIND_MAP_LIMITS.maxBodyLength,
                description: "add_node: optional node body",
              },
              kind: {
                type: "string",
                maxLength: MIND_MAP_LIMITS.maxKindLength,
                description: "add_node: optional node kind (free text)",
              },
              parentKey: {
                type: "string",
                maxLength: MIND_MAP_LIMITS.maxNodeKeyLength,
                description: "add_node: optional existing parent node key",
              },
              status: {
                type: "string",
                enum: [...MIND_MAP_STATUSES],
                description: "add_node / update_status: node status",
              },
              fromKey: {
                type: "string",
                maxLength: MIND_MAP_LIMITS.maxNodeKeyLength,
                description: "link: source node key",
              },
              toKey: {
                type: "string",
                maxLength: MIND_MAP_LIMITS.maxNodeKeyLength,
                description: "link: target node key",
              },
              rel: {
                type: "string",
                maxLength: MIND_MAP_LIMITS.maxRelLength,
                description: "link: relation label (default relates)",
              },
            },
            required: ["op"],
            additionalProperties: false,
          },
        },
      },
      required: ["ops"],
      additionalProperties: false,
    },
    // ops 里是模型写的自由文本笔记（标题/正文可含换行与符号）：整棵子树只做
    // 长度/深度闸，不走危险模式匹配——落库走 ORM、只读渲染，无 shell 拼接点。
    freeTextFields: ["ops"],
    tier: "write",
    effectBound: "call",
    resourceKind: "none",
  },
];
