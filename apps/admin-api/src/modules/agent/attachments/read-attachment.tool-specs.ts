import type { AgentToolSpec } from "../tools/tool-registry";
import {
  ATTACHMENT_TOOL_DEFAULT_MAX_CHARS,
  ATTACHMENT_TOOL_MAX_MAX_CHARS,
  ATTACHMENT_TOOL_MIN_MAX_CHARS,
} from "./agent-attachments.constants";

export const LIST_ATTACHMENTS_TOOL_NAME = "list_attachments";
export const READ_ATTACHMENT_TOOL_NAME = "read_attachment";

export const LIST_ATTACHMENTS_TOOL_SPEC: AgentToolSpec = {
  name: LIST_ATTACHMENTS_TOOL_NAME,
  description:
    "列出当前会话内已持久化的附件清单（文件名、类型、大小、脱敏状态与文本长度）。" +
    "跨轮次或重连后可先调此工具获取 attachmentId，再调 read_attachment 分页读取文本内容。",
  parameters: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  tier: "read",
  effectBound: "call",
  resourceKind: "none",
};

export const READ_ATTACHMENT_TOOL_SPEC: AgentToolSpec = {
  name: READ_ATTACHMENT_TOOL_NAME,
  description:
    "按 attachmentId 分页只读回读当前会话内已持久化文本附件的脱敏内容（支持 offset / maxChars 切片）。" +
    "仅限读取本会话附件；图片/二进制附件将返回元信息与不可按文本读取提示。",
  parameters: {
    type: "object",
    properties: {
      attachmentId: {
        type: "string",
        description: "目标附件的 UUID（来自 list_attachments 或上传回执）",
      },
      offset: {
        type: "integer",
        minimum: 0,
        description: "读取起始字符偏移量（默认 0）",
      },
      maxChars: {
        type: "integer",
        minimum: ATTACHMENT_TOOL_MIN_MAX_CHARS,
        maximum: ATTACHMENT_TOOL_MAX_MAX_CHARS,
        description: `本次最多返回的字符数（默认 ${ATTACHMENT_TOOL_DEFAULT_MAX_CHARS}，范围 ${ATTACHMENT_TOOL_MIN_MAX_CHARS}..${ATTACHMENT_TOOL_MAX_MAX_CHARS}）`,
      },
    },
    required: ["attachmentId"],
    additionalProperties: false,
  },
  tier: "read",
  effectBound: "call",
  resourceKind: "none",
};

export const READ_ATTACHMENT_TOOL_SPECS: readonly AgentToolSpec[] = [
  LIST_ATTACHMENTS_TOOL_SPEC,
  READ_ATTACHMENT_TOOL_SPEC,
];
