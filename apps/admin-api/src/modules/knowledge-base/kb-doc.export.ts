/**
 * W43-C 切片：知识库导出的纯函数装配（格式 / 文件名 / 序列化）。
 *
 * 无 IO、无 Nest 依赖，便于单测；可见性过滤在 `kb-doc.service` 侧完成，
 * 本文件只负责把**已经可见**的行渲染成 md / json 文本。
 */
import type { KbDocExportFormat } from "./dto/kb-doc.dto";
import type { KbDocRow } from "./kb-doc.service";

/** 导出文档的扁平视图（不回传 archivedAt / aclUserIds 等内部字段）。 */
export interface KbDocExportDoc {
  id: string;
  title: string;
  content: string;
  folder: string;
  tags: string[];
  visibility: string;
  sensitivity: string | null;
  projectId: string | null;
  ownerUserId: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** 导出元信息（两种格式同一份）。 */
export interface KbDocExportMeta {
  exportedAt: Date;
  projectId: string | null;
}

/** 序列化单篇文档为扁平视图；时间字段归一 ISO 字符串。 */
export function serializeKbDoc(doc: KbDocRow): KbDocExportDoc {
  return {
    id: doc.id,
    title: doc.title,
    content: doc.content,
    folder: doc.folder,
    tags: doc.tags,
    visibility: doc.visibility,
    sensitivity: doc.sensitivity,
    projectId: doc.projectId,
    ownerUserId: doc.ownerUserId,
    version: doc.version,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

/** UTC 时间戳文件名片段：`YYYYMMDD-HHmmss`。 */
function exportStamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

/**
 * 装配下载文件名（带时间戳）：`kb-docs-20261226-153012.md` / `.json`。
 * 文件名只含安全字符，不回传用户可控片段。
 */
export function buildExportFilename(
  format: KbDocExportFormat,
  exportedAt: Date,
): string {
  return `kb-docs-${exportStamp(exportedAt)}.${format}`;
}

/** 渲染 Markdown 导出文本。 */
export function formatKbDocsMarkdown(
  docs: KbDocRow[],
  meta: KbDocExportMeta,
): string {
  const lines: string[] = [
    "# 知识库导出",
    "",
    `> 导出时间：${meta.exportedAt.toISOString()}`,
    `> 项目：${meta.projectId ?? "全部可见文档"}`,
    `> 文档数：${docs.length}`,
    "",
  ];
  for (const doc of docs) {
    const metaLines = [
      `目录：${doc.folder || "—"}`,
      `标签：${doc.tags.length > 0 ? doc.tags.join("、") : "—"}`,
      `可见范围：${doc.visibility}`,
      `敏感级：${doc.sensitivity ?? "internal"}`,
      `版本：${doc.version}`,
      `更新时间：${doc.updatedAt.toISOString()}`,
    ];
    lines.push(`## ${doc.title}`, "");
    for (const m of metaLines) lines.push(`- ${m}`);
    lines.push("", doc.content.trim(), "", "---", "");
  }
  return lines.join("\n");
}

/** 渲染 JSON 导出文本（结构化数组 + 元信息信封）。 */
export function formatKbDocsJson(
  docs: KbDocRow[],
  meta: KbDocExportMeta,
): string {
  const payload = {
    exportedAt: meta.exportedAt.toISOString(),
    projectId: meta.projectId,
    count: docs.length,
    docs: docs.map(serializeKbDoc),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}
