import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { resolveViewerUserId } from "../agent/runtime/agent-session-ownership";
import {
  KB_DOC_CONTENT_MAX_LENGTH,
  KB_DOC_TITLE_MAX_LENGTH,
  type CreateKbDocDto,
} from "../knowledge-base/dto/kb-doc.dto";
import {
  TaskCodeSource,
  TaskRuntime,
  TaskStatus,
  TaskTriggerType,
} from "../task/entities/task.entity";
import type {
  PromoteSessionWorkspaceItemDto,
  WorkspacePromoteProvenanceDto,
} from "./dto/session-workspace.dto";
import type {
  SessionWorkspaceArtifactType,
  SessionWorkspaceItem,
} from "./entities/session-workspace-item.entity";
import { sha256Hex, splitContentLines } from "./session-workspace-diff.util";

export interface PromoteSessionContext {
  id: string;
  title: string | null;
  kind?: string | null;
}

const DEFAULT_KB_FOLDER = "session-artifacts";
const CHECKLIST_OR_BULLET_RE =
  /^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)(.+)$/;

function dedupeTags(tags: readonly string[], maxLen = 64): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim().slice(0, maxLen);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function escapeYamlScalar(value: string): string {
  const cleaned = value.replace(/[\r\n]+/g, " ").trim();
  if (!cleaned) return '""';
  if (/^[a-zA-Z0-9._:/-]+$/.test(cleaned)) {
    return cleaned;
  }
  return JSON.stringify(cleaned);
}

/** 根据标题与产物 ID 生成合法的 SOP slug（符合 DraftSopDto `^[a-z0-9][a-z0-9-]{0,127}$`）。 */
export function buildSafeSopSlug(
  preferredSlug: string | undefined,
  title: string,
  itemId: string,
): string {
  const normalize = (raw: string): string =>
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .replace(/-{2,}/g, "-")
      .slice(0, 128);

  if (preferredSlug) {
    const clean = normalize(preferredSlug);
    if (clean.length > 0) return clean;
  }

  const fromTitle = normalize(title);
  const shortId =
    itemId
      .replace(/[^a-z0-9]/gi, "")
      .toLowerCase()
      .slice(0, 8) || "item";
  if (fromTitle.length >= 3) {
    return `${fromTitle.slice(0, 118)}-${shortId}`.slice(0, 128);
  }
  return `session-artifact-${shortId}`;
}

/** 按产物语言或类型推断 TaskRuntime（默认 SHELL）。 */
export function inferTaskRuntime(
  artifactType: SessionWorkspaceArtifactType,
  language: string | null,
  explicitRuntime?: TaskRuntime,
): TaskRuntime {
  if (explicitRuntime) return explicitRuntime;
  const lang = (language ?? "").trim().toLowerCase();
  if (lang === "python" || lang === "py" || lang === "python3") {
    return TaskRuntime.PYTHON;
  }
  if (
    lang === "node" ||
    lang === "nodejs" ||
    lang === "javascript" ||
    lang === "js" ||
    lang === "typescript" ||
    lang === "ts" ||
    lang === "mjs" ||
    lang === "cjs"
  ) {
    return TaskRuntime.NODE;
  }
  if (
    lang === "sh" ||
    lang === "bash" ||
    lang === "zsh" ||
    lang === "shell" ||
    lang === "shellscript"
  ) {
    return TaskRuntime.SHELL;
  }
  if (artifactType === "code" && !lang) {
    return TaskRuntime.PYTHON;
  }
  return TaskRuntime.SHELL;
}

/** 构造统一的企业资产沉淀血缘元信息。 */
export function buildPromoteProvenance(
  item: SessionWorkspaceItem,
  session: PromoteSessionContext,
  user: AuthUser,
  promotedAt: string,
): WorkspacePromoteProvenanceDto {
  return {
    sourceType: "session_workspace_item",
    sessionId: session.id,
    sessionTitle: session.title ?? null,
    itemId: item.id,
    itemTitle: item.title,
    itemVersion: item.version,
    artifactType: item.artifactType,
    language: item.language ?? null,
    sourceStepSeq: item.sourceStepSeq ?? null,
    contentSha256: item.metadataJson?.contentSha256 || sha256Hex(item.content),
    promotedAt,
    promotedByUserId: resolveViewerUserId(user),
    promotedByUsername:
      typeof user.username === "string" && user.username.trim().length > 0
        ? user.username.trim()
        : null,
  };
}

function buildProvenanceFooterMarkdown(
  provenance: WorkspacePromoteProvenanceDto,
): string {
  const lines = [
    "",
    "---",
    "",
    "### Provenance / 来源血缘",
    `- **Source**: Session Canvas Artifact (\`${provenance.artifactType}\`)`,
    `- **Session ID**: \`${provenance.sessionId}\`${provenance.sessionTitle ? ` (${provenance.sessionTitle})` : ""}`,
    `- **Workspace Item ID**: \`${provenance.itemId}\` (v${provenance.itemVersion})`,
  ];
  if (provenance.sourceStepSeq !== null) {
    lines.push(`- **Source Step Seq**: #${provenance.sourceStepSeq}`);
  }
  lines.push(
    `- **Content SHA-256**: \`${provenance.contentSha256.slice(0, 16)}\``,
  );
  lines.push(`- **Promoted At**: ${provenance.promotedAt}`);
  return lines.join("\n");
}

function formatArtifactAsMarkdown(item: SessionWorkspaceItem): string {
  const trimmed = item.content.trim();
  const body = trimmed.length > 0 ? trimmed : "(empty)";

  switch (item.artifactType) {
    case "markdown":
    case "checklist":
      return body;
    case "mermaid":
      return ["```mermaid", body, "```"].join("\n");
    case "json":
      return ["```json", body, "```"].join("\n");
    case "csv":
      return ["```csv", body, "```"].join("\n");
    case "html_preview":
      return [
        "> Note: Originated from an `html_preview` canvas artifact (render only in a sandboxed frame).",
        "",
        "```html",
        body,
        "```",
      ].join("\n");
    case "code": {
      const fenceLang = (item.language ?? "").replace(/[^a-zA-Z0-9_+#.-]/g, "");
      return [`\`\`\`${fenceLang}`, body, "```"].join("\n");
    }
  }
}

/** 构造知识库文档创建载荷（对齐 `CreateKbDocDto` 全部字段与长度限制）。 */
export function buildKbDocPromotePayload(
  item: SessionWorkspaceItem,
  dto: PromoteSessionWorkspaceItemDto,
  provenance: WorkspacePromoteProvenanceDto,
): CreateKbDocDto {
  const title = (dto.title?.trim() || item.title).slice(
    0,
    KB_DOC_TITLE_MAX_LENGTH,
  );
  const folder = (dto.folder?.trim() || DEFAULT_KB_FOLDER).slice(0, 500);
  const tags = dedupeTags([
    "session-canvas",
    `artifact:${item.artifactType}`,
    ...(Array.isArray(item.tags) ? item.tags : []),
    ...(Array.isArray(dto.tags) ? dto.tags : []),
  ]);

  const includeFooter = dto.includeProvenanceFooter !== false;
  const footer = includeFooter ? buildProvenanceFooterMarkdown(provenance) : "";
  const summaryBlock =
    item.summary && item.summary.trim().length > 0
      ? `> ${item.summary.trim()}\n\n`
      : "";

  const markdownBody = `${summaryBlock}${formatArtifactAsMarkdown(item)}`;
  const maxBodyLen = Math.max(
    200,
    KB_DOC_CONTENT_MAX_LENGTH - footer.length - 64,
  );
  const boundedBody =
    markdownBody.length > maxBodyLen
      ? `${markdownBody.slice(0, maxBodyLen)}\n\n...(truncated for KB doc size limit)`
      : markdownBody;

  const content = `${boundedBody}${footer}`.slice(0, KB_DOC_CONTENT_MAX_LENGTH);

  return {
    title,
    content: content.trim().length > 0 ? content : `# ${title}`,
    folder,
    tags,
    visibility: dto.visibility ?? "private",
    ...(dto.visibility === "project" && dto.projectId
      ? { projectId: dto.projectId }
      : {}),
    sensitivity: dto.sensitivity ?? "internal",
  };
}

/** 构造 SOP 草稿预填载荷（对齐 `POST /api/sops` 的 `DraftSopDto`）。 */
export function buildSopDraftPromotePayload(
  item: SessionWorkspaceItem,
  dto: PromoteSessionWorkspaceItemDto,
  provenance: WorkspacePromoteProvenanceDto,
): Record<string, unknown> {
  const title = (dto.title?.trim() || item.title).slice(0, 255);
  const slug = buildSafeSopSlug(dto.slug, title, item.id);
  const tags = dedupeTags([
    "from-session-canvas",
    item.artifactType,
    ...(Array.isArray(item.tags) ? item.tags : []),
    ...(Array.isArray(dto.tags) ? dto.tags : []),
  ]);

  const frontMatterLines = [
    `name: ${escapeYamlScalar(title)}`,
    `slug: ${escapeYamlScalar(slug)}`,
    `status: draft`,
    `source_session_id: ${escapeYamlScalar(provenance.sessionId)}`,
    `source_workspace_item_id: ${escapeYamlScalar(provenance.itemId)}`,
    `source_workspace_item_version: ${provenance.itemVersion}`,
    `source_artifact_type: ${escapeYamlScalar(provenance.artifactType)}`,
  ];
  if (provenance.sourceStepSeq !== null) {
    frontMatterLines.push(`source_step_seq: ${provenance.sourceStepSeq}`);
  }
  if (tags.length > 0) {
    frontMatterLines.push("tags:");
    for (const tag of tags) {
      frontMatterLines.push(`  - ${escapeYamlScalar(tag)}`);
    }
  }
  const frontMatterYaml = frontMatterLines.join("\n");

  const extractedSteps = splitContentLines(item.content)
    .map((line) => {
      const m = line.match(CHECKLIST_OR_BULLET_RE);
      return m ? m[1].trim() : null;
    })
    .filter((s): s is string => Boolean(s))
    .slice(0, 50);

  const sections: string[] = [`# ${title}`];
  if (item.summary && item.summary.trim().length > 0) {
    sections.push("", "## 目标与背景", "", item.summary.trim());
  }
  if (item.artifactType === "checklist" && extractedSteps.length > 0) {
    sections.push("", "## 执行检查步骤", "");
    extractedSteps.forEach((step, index) => {
      sections.push(`${index + 1}. ${step}`);
    });
    sections.push("", "## 原始画布清单", "", item.content.trim());
  } else {
    sections.push(
      "",
      "## 操作指引与参考内容",
      "",
      formatArtifactAsMarkdown(item),
    );
  }

  if (dto.includeProvenanceFooter !== false) {
    sections.push(buildProvenanceFooterMarkdown(provenance));
  }

  return {
    slug,
    title,
    status: "draft",
    frontMatterYaml,
    bodyMarkdown: sections.join("\n"),
    ...(dto.applicationId ? { applicationId: dto.applicationId } : {}),
    extractedSteps,
    provenance: {
      sessionId: provenance.sessionId,
      itemId: provenance.itemId,
      itemVersion: provenance.itemVersion,
      sourceStepSeq: provenance.sourceStepSeq,
    },
  };
}

/** 构造自动化任务草稿预填载荷（对齐 `POST /api/tasks` 的 `CreateTaskDto`，默认 paused + manual）。 */
export function buildTaskDraftPromotePayload(
  item: SessionWorkspaceItem,
  dto: PromoteSessionWorkspaceItemDto,
  provenance: WorkspacePromoteProvenanceDto,
): Record<string, unknown> {
  const rawName = (dto.title?.trim() || item.title)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim();
  const name = (rawName || `canvas-task-${item.id.slice(0, 8)}`).slice(0, 255);
  const runtime = inferTaskRuntime(
    item.artifactType,
    item.language,
    dto.runtime,
  );
  const triggerType = dto.triggerType ?? TaskTriggerType.MANUAL;

  let glueSource: string;
  if (item.artifactType === "code") {
    glueSource = item.content;
  } else {
    const commentPrefix = runtime === TaskRuntime.NODE ? "//" : "#";
    const headerLines = [
      `${commentPrefix} Draft task promoted from AutoCodeFlow Session Canvas`,
      `${commentPrefix} sessionId: ${provenance.sessionId}`,
      `${commentPrefix} itemId: ${provenance.itemId} (v${provenance.itemVersion}, type=${provenance.artifactType})`,
      "",
    ];
    const commentedBody = splitContentLines(item.content)
      .slice(0, 200)
      .map((line) => `${commentPrefix} ${line}`);
    glueSource = [...headerLines, ...commentedBody].join("\n");
  }

  const descriptionParts = [
    item.summary?.trim() || `由会话画布产物《${item.title}》沉淀的任务草稿。`,
    `来源会话: ${provenance.sessionId} / 产物: ${provenance.itemId} (v${provenance.itemVersion})`,
  ];

  const tags = dedupeTags([
    "from-session-canvas",
    item.artifactType,
    ...(Array.isArray(item.tags) ? item.tags : []),
    ...(Array.isArray(dto.tags) ? dto.tags : []),
  ]);

  return {
    name,
    description: descriptionParts.join("\n"),
    status: TaskStatus.PAUSED,
    triggerType,
    runtime,
    codeSource: TaskCodeSource.GLUE,
    glueSource,
    glueRemark: `Promoted from session ${provenance.sessionId} workspace item ${provenance.itemId} v${provenance.itemVersion}`,
    tags,
    provenance: {
      sessionId: provenance.sessionId,
      itemId: provenance.itemId,
      itemVersion: provenance.itemVersion,
      sourceStepSeq: provenance.sourceStepSeq,
    },
  };
}
