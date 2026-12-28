import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AgentSession } from "../entities/agent-session.entity";
import type { AgentStep } from "../entities/agent-step.entity";
import {
  assertAgentSessionAccess,
  canAccessAgentSession,
} from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import { AgentSessionReference } from "./entities/agent-session-reference.entity";
import { SessionReferenceErrors } from "./session-reference.errors";
import {
  buildSessionReferenceBlock,
  clipSnapshotText,
  invalidSeqEntries,
  normalizeSeqs,
  SESSION_REFERENCE_TRUNCATED_MARK,
  snapshotFromSteps,
} from "./session-reference.util";

/** 未指定 messageSeqs 时，缺省引用源会话最近的多少条（有正文的）步骤。 */
export const SESSION_REFERENCE_DEFAULT_RECENT_STEPS = 20;

/** label 上限（与 checkpoint 切片同口径）。 */
export const SESSION_REFERENCE_MAX_LABEL_LENGTH = 200;

export interface CreateSessionReferenceOptions {
  /** 被引用的源会话 id。 */
  fromSessionId: string;
  /** 显式指定引用哪些源步骤；缺省 = 最近的若干条（全部 ≤ 源会话当前最大 seq）。 */
  messageSeqs?: number[] | null;
  /** 展示标签：只作为快照的标题行，不改变快照正文语义。 */
  label?: string | null;
}

/** 引用视图：行本身 + 由快照派生的只读字段（truncated / block）。 */
export interface AgentSessionReferenceView {
  id: string;
  fromSessionId: string;
  toSessionId: string;
  messageSeqs: number[];
  snapshotText: string;
  capturedThroughSeq: number;
  /** 快照是否被 4000 字上限（或单步上限）裁剪过。 */
  truncated: boolean;
  createdBy: string | null;
  createdAt: Date;
  /** 注入目标会话时使用的固定引用块（只读快照，不带系统提示）。 */
  block: string;
}

/**
 * W20 session-reference slice：跨会话引用的创建 / 列表 / 详情 / 删除。
 *
 * ## 语义（照 R13 session-reference 的口径收窄为最小片）
 *
 * 一行引用 = 「源会话的若干步」冻结成只读快照并关联到目标会话。
 * 写入时一次性把快照正文算好存下来，此后：
 *   · 读取侧永远直接用 snapshotText，不拿 messageSeqs 回源会话重解释
 *     （源会话后续继续追加步骤不会改变已完成的引用内容）；
 *   · capturedThroughSeq 记的是源会话自己生成序列里的坐标，不是目标会话的
 *     seq —— 存证用途，不参与读取渲染。
 *
 * ## 权限（越权与不存在同形）
 *
 * 创建要求 viewer 对源、目标会话都可访问（assertAgentSessionAccess，
 * ADMIN 全量 / USER 仅本人）；不可访问与不存在同样抛 AGENT_SESSION_NOT_FOUND，
 * 不泄露会话存在性。读 / 删按引用维度收敛为 SESSION_REFERENCE_NOT_FOUND。
 */
@Injectable()
export class AgentSessionReferenceService {
  constructor(
    @InjectRepository(AgentSessionReference)
    private readonly references: Repository<AgentSessionReference>,
    private readonly sessions: AgentSessionService,
  ) {}

  /** 创建一条跨会话引用：校验两端会话可见 → 取源 steps → 冻结快照 → 落库。 */
  async create(
    toSessionId: string,
    options: CreateSessionReferenceOptions,
    viewer: AuthUser | null | undefined,
  ): Promise<AgentSessionReferenceView> {
    const fromSessionId =
      typeof options?.fromSessionId === "string"
        ? options.fromSessionId.trim()
        : "";
    if (!fromSessionId) {
      throw SessionReferenceErrors.invalidInput("fromSessionId 不能为空");
    }
    if (fromSessionId === toSessionId) {
      throw SessionReferenceErrors.invalidInput("源会话与目标会话不能相同");
    }
    const invalidSeqs = invalidSeqEntries(options?.messageSeqs);
    if (invalidSeqs.length > 0) {
      throw SessionReferenceErrors.invalidInput(
        "messageSeqs 只能是正整数 seq（非法项：" +
          JSON.stringify(invalidSeqs.slice(0, 5)) +
          "）",
      );
    }
    const label = this.normalizeLabel(options?.label);
    // Wave 41（r77 B-1）：注入目标会话属写操作，交接接收人只读不可写。
    const to = await this.requireAccessibleSession(
      toSessionId,
      viewer,
      "write",
    );
    const from = await this.requireAccessibleSession(fromSessionId, viewer);
    const steps = await this.sessions.listSteps(from.id);
    const picked = this.pickSteps(steps, normalizeSeqs(options?.messageSeqs));
    const snapshot = snapshotFromSteps(picked.steps, picked.capturedThroughSeq);
    const body = snapshot.text.trim();
    if (!body) {
      throw SessionReferenceErrors.invalidInput("源会话没有可引用的正文");
    }
    const snapshotText = clipSnapshotText(label ? label + "\n" + body : body);
    const row = this.references.create({
      fromSessionId: from.id,
      toSessionId: to.id,
      messageSeqs: picked.steps.map((step) => step.seq).sort((a, b) => a - b),
      snapshotText,
      capturedThroughSeq: picked.capturedThroughSeq,
      createdBy: this.actorOf(viewer),
    });
    // adr-026-exempt: 新建引用行的首次 insert，无前置状态可断言
    const saved = await this.references.save(row);
    return this.toView(saved);
  }

  /** 目标会话下的全部引用（createdAt 倒序）；不可见会话同形 404。 */
  async list(
    toSessionId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<AgentSessionReferenceView[]> {
    await this.requireAccessibleSession(toSessionId, viewer);
    const rows = await this.references.find({
      where: { toSessionId },
      order: { createdAt: "DESC", id: "DESC" },
    });
    const visible: AgentSessionReferenceView[] = [];
    const cache = new Map<string, AgentSession | null>();
    for (const row of rows) {
      const okFrom = await this.isSessionVisible(
        row.fromSessionId,
        viewer,
        cache,
      );
      if (!okFrom) continue;
      const okTo = await this.isSessionVisible(row.toSessionId, viewer, cache);
      if (!okTo) continue;
      visible.push(this.toView(row));
    }
    return visible;
  }

  /** 单条引用详情；不存在与不可见同形 404。 */
  async get(
    id: string,
    viewer: AuthUser | null | undefined,
  ): Promise<AgentSessionReferenceView> {
    const row = await this.requireVisibleReference(id, viewer);
    return this.toView(row);
  }

  /** 删除一条引用；不存在与不可见同形 404。 */
  async remove(
    id: string,
    viewer: AuthUser | null | undefined,
  ): Promise<{ id: string; deleted: true }> {
    // Wave 41（r77 B-1）：删除引用属写操作，交接接收人只读不可删。
    const row = await this.requireVisibleReference(id, viewer, "write");
    await this.references.delete({ id: row.id });
    return { id: row.id, deleted: true };
  }

  // ── 内部 ──────────────────────────────────────────────────────

  /**
   * 选出要引用的步骤，并给出快照覆盖到的源会话坐标。
   *
   * 显式 seq：必须全部真实存在于源会话（缺一个就拒绝，不静默丢），
   *   capturedThroughSeq = 其中最大 seq。
   * 缺省：取源会话最近 SESSION_REFERENCE_DEFAULT_RECENT_STEPS 条有正文的步骤，
   *   capturedThroughSeq = 源会话当前最大 seq（= 快照看到的位置）。
   */
  private pickSteps(
    steps: readonly AgentStep[],
    requested: readonly number[],
  ): { steps: AgentStep[]; capturedThroughSeq: number } {
    const maxSeq = steps.reduce((max, step) => Math.max(max, step.seq), 0);
    if (requested.length === 0) {
      const withBody = steps.filter(
        (step) => typeof step.content === "string" && step.content.trim(),
      );
      const tail = withBody.slice(-SESSION_REFERENCE_DEFAULT_RECENT_STEPS);
      return { steps: tail, capturedThroughSeq: maxSeq };
    }
    const known = new Set(steps.map((step) => step.seq));
    const missing = requested.filter((seq) => !known.has(seq));
    if (missing.length > 0) {
      throw SessionReferenceErrors.invalidInput(
        "源会话中不存在这些 seq：" + missing.join(","),
      );
    }
    const wanted = new Set(requested);
    return {
      steps: steps.filter((step) => wanted.has(step.seq)),
      capturedThroughSeq: requested[requested.length - 1],
    };
  }

  /** 归属拦截：不可访问与不存在同形 404（不泄露会话存在性）。 */
  private async requireAccessibleSession(
    sessionId: string,
    viewer: AuthUser | null | undefined,
    mode: "read" | "write" = "read",
  ): Promise<AgentSession> {
    const session = await this.sessions.findById(sessionId);
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    assertAgentSessionAccess(viewer, session, { mode });
    return session;
  }

  /** 按引用维度收敛：行不存在，或两端任一会话不可访问 ⇒ 同形 404。 */
  private async requireVisibleReference(
    id: string,
    viewer: AuthUser | null | undefined,
    mode: "read" | "write" = "read",
  ): Promise<AgentSessionReference> {
    const row = await this.references.findOne({ where: { id } });
    if (!row) throw SessionReferenceErrors.notFound();
    const cache = new Map<string, AgentSession | null>();
    const okFrom = await this.isSessionVisible(
      row.fromSessionId,
      viewer,
      cache,
      mode,
    );
    const okTo = await this.isSessionVisible(
      row.toSessionId,
      viewer,
      cache,
      mode,
    );
    if (!okFrom || !okTo) throw SessionReferenceErrors.notFound();
    return row;
  }

  private async isSessionVisible(
    sessionId: string,
    viewer: AuthUser | null | undefined,
    cache: Map<string, AgentSession | null>,
    mode: "read" | "write" = "read",
  ): Promise<boolean> {
    let session = cache.get(sessionId);
    if (session === undefined) {
      session = await this.sessions.findById(sessionId);
      cache.set(sessionId, session);
    }
    if (!session) return false;
    return canAccessAgentSession(viewer, session, { mode });
  }

  private normalizeLabel(label: string | null | undefined): string | null {
    if (label === null || label === undefined) return null;
    const trimmed = String(label).trim();
    if (!trimmed) return null;
    if (trimmed.length > SESSION_REFERENCE_MAX_LABEL_LENGTH) {
      throw SessionReferenceErrors.invalidInput(
        "label 最长 " + SESSION_REFERENCE_MAX_LABEL_LENGTH + " 个字符",
      );
    }
    return trimmed;
  }

  private actorOf(viewer: AuthUser | null | undefined): string | null {
    if (!viewer) return null;
    const username =
      typeof viewer.username === "string" ? viewer.username.trim() : "";
    if (username) return "user:" + username;
    if (viewer.id !== undefined && viewer.id !== null) {
      return "user:" + viewer.id;
    }
    return null;
  }

  private toView(row: AgentSessionReference): AgentSessionReferenceView {
    const messageSeqs = Array.isArray(row.messageSeqs) ? row.messageSeqs : [];
    const snapshotText = row.snapshotText ?? "";
    return {
      id: row.id,
      fromSessionId: row.fromSessionId,
      toSessionId: row.toSessionId,
      messageSeqs,
      snapshotText,
      capturedThroughSeq: row.capturedThroughSeq ?? 0,
      truncated: snapshotText.endsWith(SESSION_REFERENCE_TRUNCATED_MARK),
      createdBy: row.createdBy ?? null,
      createdAt: row.createdAt,
      block: buildSessionReferenceBlock({ id: row.id, snapshotText }),
    };
  }
}
