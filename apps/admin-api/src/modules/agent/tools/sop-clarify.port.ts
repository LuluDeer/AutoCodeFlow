/**
 * ARCH-03：agent 工具层 → sop 域的窄端口。
 *
 * 背景：`ToolBinderService` / `ToolExecutorService` 直接注入 `SopService`，
 * 形成 agent ↔ sop 装配期双向 forwardRef 环。本端口只暴露工具层**实际调用到**
 * 的方法（SOP 工具绑定 + 澄清答复归属校验），agent 侧只依赖本文件接口，
 * 实现由 SopModule 用 `useExisting` 绑定到 `SopService`。
 */
export const SOP_CLARIFY_PORT = Symbol("SOP_CLARIFY_PORT");

/** SOP 行的只读视图：工具层只按 id/slug 等扁平字段投影，不回引 sop 实体类型。 */
export interface SopSummaryView {
  id: string;
  slug?: string;
  [key: string]: unknown;
}

export interface SopListOptions {
  status?: string;
  page?: number;
  pageSize?: number;
}

export interface SopDraftInput {
  slug: string;
  title: string;
  frontMatterYaml?: string;
  bodyMarkdown?: string;
  applicationId?: string | null;
  createdBy: string;
  convertKey?: string | null;
}

export interface SopPublishInput {
  sopId: string;
  bump?: "patch" | "minor" | "major";
  changelog?: string;
  publishedBy: string;
}

export interface SopAssignInput {
  sopId: string;
  version?: string;
  executorId: string;
  parentSessionId?: string | null;
  assignedBy: string;
}

export interface SopReplyClarificationInput {
  clarificationId: string;
  resolution: string;
  answer: string;
  amendedFrontMatterYaml?: string;
  amendedBodyMarkdown?: string;
  changelog?: string;
  replyBy: string;
}

/** 澄清答复的归属投影（复核会话校验用）。 */
export interface SopClarifyScopeInfo {
  assignmentId: string;
  sopId: string;
  reviewSessionId: string | null;
}

export interface SopClarifyPort {
  list(
    options: SopListOptions,
  ): Promise<{ items: SopSummaryView[]; total: number }>;

  getSop(id: string): Promise<SopSummaryView>;

  getBySlug(slug: string): Promise<SopSummaryView>;

  draft(input: SopDraftInput): Promise<SopSummaryView>;

  publish(
    input: SopPublishInput,
  ): Promise<{ sop: SopSummaryView; version: unknown }>;

  assign(input: SopAssignInput): Promise<unknown>;

  replyClarification(
    input: SopReplyClarificationInput,
  ): Promise<{ ok: true; newSopVersion?: string }>;

  /** 澄清归属投影：查不到行返回 null。 */
  getClarificationScopeInfo(
    clarificationId: string,
  ): Promise<SopClarifyScopeInfo | null>;
}
