import type { AgentToolSpec } from "../tools/tool-registry";
import {
  ATTACHMENT_TOOL_DEFAULT_MAX_CHARS,
  ATTACHMENT_TOOL_MAX_MAX_CHARS,
  ATTACHMENT_TOOL_MAX_QUERY_LENGTH,
  ATTACHMENT_TOOL_MAX_SHEET_NAME_LENGTH,
  ATTACHMENT_TOOL_MIN_MAX_CHARS,
} from "./agent-attachments.constants";

export const LIST_ATTACHMENTS_TOOL_NAME = "list_attachments";
export const READ_ATTACHMENT_TOOL_NAME = "read_attachment";

export const LIST_ATTACHMENTS_TOOL_SPEC: AgentToolSpec = {
  name: LIST_ATTACHMENTS_TOOL_NAME,
  description:
    "列出当前会话内已持久化的附件清单（文件名、类型、大小、脱敏状态与可读文本长度；含纯文本/CSV/JSON/日志及已提取正文的 DOCX/XLSX/PPTX/PDF/ZIP 附件）。" +
    "跨轮次或重连后可先调此工具获取 attachmentId，再调 read_attachment 分页或按关键词检索内容。",
  parameters: {
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false,
  },
  tier: "read",
  effectBound: "call",
  resourceKind: "none",
};

export const READ_ATTACHMENT_TOOL_SPEC: AgentToolSpec = {
  name: READ_ATTACHMENT_TOOL_NAME,
  description:
    "按 attachmentId 只读回读当前会话内已持久化附件的脱敏文本内容（覆盖纯文本/CSV/JSON/Markdown/日志以及自动提取的 DOCX/XLSX/PPTX/PDF/ZIP 正文）。" +
    "支持 offset / maxChars 分页切片、query 关键词聚焦上下文摘录（大文档检索防撑爆上下文），以及针对 .xlsx 的 sheetName 定向工作表读取。" +
    "仅限读取本会话附件；纯图片或无法提取正文的二进制附件将返回元信息与 readable=false。",
  parameters: {
    type: "object",
    properties: {
      attachmentId: {
        type: "string",
        format: "uuid",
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
      query: {
        type: "string",
        minLength: 1,
        maxLength: ATTACHMENT_TOOL_MAX_QUERY_LENGTH,
        description:
          "可选关键词检索词（支持多词空格分隔，大小写不敏感）；传入后仅返回命中行及其上下文窗口与所属章节/工作表标题，适合在大型合同/报表/日志包内快速定位条款或异常",
      },
      sheetName: {
        type: "string",
        minLength: 1,
        maxLength: ATTACHMENT_TOOL_MAX_SHEET_NAME_LENGTH,
        description:
          "可选工作表名称（仅对 .xlsx 生效）；传入后按该工作表重新生成完整 GFM 预览表，可与 query 组合使用",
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
