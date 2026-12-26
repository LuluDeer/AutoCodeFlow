import { randomUUID } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { AgentSessionService } from "../runtime/agent-session.service";
import {
  WORKSPACE_INSTRUCTION_SCOPE_TYPES,
  WorkspaceInstructionDoc,
  type WorkspaceInstructionScopeType,
} from "./entities/workspace-instruction-doc.entity";
import { workspaceInstructionError } from "./workspace-instruction.errors";
import {
  buildInstructionPromptBlock,
  buildWorkspaceInstructionBlock,
  compareWorkspaceInstructionDocs,
  resolveWorkspaceInstructions,
  sha256Content,
  workspaceInstructionScopesForSession,
  type InstructionPromptBlockResult,
  type ResolveWorkspaceInstructionsOptions,
  type WorkspaceInstructionScopeRef,
  type WorkspaceInstructionSessionLike,
} from "./workspace-instruction.util";

/**
 * 一条 scope 的解析结果（resolveFor / loadForSession 共用）。
 *
 *  - `text` 是不含顶层标题的拼接正文；`block` 是可直接注入系统提示的
 *    `## 工作区指令` 文本段（无内容时为空串）；
 *  - `contentHash` 是 text 的 sha256（无内容时为 null），供调用方记录本次载入的
 *    内容指纹、判断「换项目/改内容后是否变了」；
 *  - included / dropped / truncated 与 resolveWorkspaceInstructions 同义。
 */
export interface WorkspaceInstructionResolution {
  text: string;
  block: string;
  contentHash: string | null;
  included: number;
  dropped: number;
  truncated: number;
}

/** loadForSession 的返回：在解析结果上带会话、作用域与命中文档 id。 */
export interface WorkspaceInstructionLoadResult extends WorkspaceInstructionResolution {
  sessionId: string;
  scopes: WorkspaceInstructionScopeRef[];
  documentIds: string[];
}

export interface WorkspaceInstructionRemoveResult {
  id: string;
  removed: boolean;
}

/**
 * Wave 21（w21-workspace-instructions）：工作区指令服务。
 *
 * - list：可按 scopeType / scopeId 过滤（含停用文档，供管理面查看）；
 * - upsert：按 (scopeType, scopeId, path) 自然键写；contentHash 每次由
 *   sha256Content(content) 现算，内容变则 hash 变；enabled 未传时新建默认 true、
 *   更新时保持原值；
 * - remove：按 id 删除；
 * - resolveFor：只取 enabled=true 的某作用域文档并解析；
 * - loadForSession：用 AgentSessionService.requireById 拿会话，按
 *   workspaceInstructionScopesForSession 推导 user / project 两个作用域后合并解析。
 *
 * 写权限：viewer 为 undefined 视为内部可信调用（与 agent-session-ownership 同款），
 * 否则仅 ADMIN 可写；HTTP 面另有 @Roles(ADMIN) 兜底。
 */
@Injectable()
export class WorkspaceInstructionService {
  private readonly logger = new Logger(WorkspaceInstructionService.name);

  constructor(
    @InjectRepository(WorkspaceInstructionDoc)
    private readonly docs: Repository<WorkspaceInstructionDoc>,
    private readonly sessions: AgentSessionService,
  ) {}

  /** 查询工作区指令（可选按作用域过滤）；返回按级联顺序排序的实体行。 */
  async list(
    scopeType?: WorkspaceInstructionScopeType,
    scopeId?: string,
  ): Promise<WorkspaceInstructionDoc[]> {
    const where: Record<string, unknown> = {};
    if (scopeType !== undefined && scopeType !== null) {
      where.scopeType = this.requireScopeType(scopeType);
    }
    if (scopeId !== undefined && scopeId !== null) {
      where.scopeId = this.requireBoundedText(scopeId, "作用域编号", 128);
    }
    const rows = await this.docs.find({ where });
    return [...rows].sort(compareWorkspaceInstructionDocs);
  }

  /**
   * 新增或更新一条工作区指令（按 scopeType + scopeId + path 自然键）。
   * 传 enabled=undefined：新建默认启用，更新保持原值。
   */
  async upsert(
    scopeType: WorkspaceInstructionScopeType,
    scopeId: string,
    path: string,
    content: string,
    enabled?: boolean,
    viewer?: AuthUser | null,
  ): Promise<WorkspaceInstructionDoc> {
    this.assertCanWrite(viewer);
    const nextScopeType = this.requireScopeType(scopeType);
    const nextScopeId = this.requireBoundedText(scopeId, "作用域编号", 128);
    const nextPath = this.requireBoundedText(path, "指令路径", 512);
    if (typeof content !== "string") {
      throw workspaceInstructionError(
        "WORKSPACE_INSTRUCTION_INVALID_ARGUMENT",
        {
          detail: "指令正文必须是文本",
        },
      );
    }
    if (enabled !== undefined && typeof enabled !== "boolean") {
      throw workspaceInstructionError(
        "WORKSPACE_INSTRUCTION_INVALID_ARGUMENT",
        {
          detail: "启用标记必须是布尔值",
        },
      );
    }

    const contentHash = sha256Content(content);
    const updatedBy = viewer?.username?.trim() || null;
    let existing = await this.findExact(nextScopeType, nextScopeId, nextPath);

    if (!existing) {
      const row = this.docs.create({
        id: randomUUID(),
        scopeType: nextScopeType,
        scopeId: nextScopeId,
        path: nextPath,
        content,
        contentHash,
        enabled: enabled === undefined ? true : enabled,
        updatedBy,
      } as Partial<WorkspaceInstructionDoc>);
      try {
        // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写），不覆盖并发状态
        return await this.docs.save(row);
      } catch (error) {
        // 并发插入撞唯一索引：回读既有行后走条件更新路径。
        existing = await this.findExact(nextScopeType, nextScopeId, nextPath);
        if (!existing) throw error;
      }
    }

    const nextEnabled = enabled === undefined ? existing.enabled : enabled;
    if (
      existing.content === content &&
      // constant-time-exempt: contentHash 是自己刚对 content 算出的 sha256，比的是「内容变没变」；两侧同源，无攻击者可控输入、无秘密可泄
      existing.contentHash === contentHash &&
      existing.enabled === nextEnabled
    ) {
      return existing;
    }

    // 条件写：只更新读到的那个 contentHash 版本；并发改动会 0 行命中。
    const result = await this.docs.update(
      { id: existing.id, contentHash: existing.contentHash },
      {
        content,
        contentHash,
        enabled: nextEnabled,
        updatedBy,
        updatedAt: new Date(),
      },
    );
    if ((result?.affected ?? 0) !== 1) {
      const latest = await this.findExact(nextScopeType, nextScopeId, nextPath);
      if (
        latest &&
        latest.content === content &&
        // constant-time-exempt: 同上——与自己刚算出的 contentHash 比较判断是否已落成同一版本，同源值非凭据
        latest.contentHash === contentHash &&
        latest.enabled === nextEnabled
      ) {
        return latest;
      }
      throw workspaceInstructionError("WORKSPACE_INSTRUCTION_WRITE_CONFLICT", {
        id: existing.id,
      });
    }
    return (
      (await this.findExact(nextScopeType, nextScopeId, nextPath)) ?? {
        ...existing,
        content,
        contentHash,
        enabled: nextEnabled,
        updatedBy,
      }
    );
  }

  /** 按 id 删除一条工作区指令（仅管理员）。 */
  async remove(
    id: string,
    viewer?: AuthUser | null,
  ): Promise<WorkspaceInstructionRemoveResult> {
    this.assertCanWrite(viewer);
    if (typeof id !== "string" || !id.trim()) {
      throw workspaceInstructionError(
        "WORKSPACE_INSTRUCTION_INVALID_ARGUMENT",
        {
          detail: "指令编号不能为空",
        },
      );
    }
    const row = await this.docs.findOne({ where: { id } });
    if (!row) {
      throw workspaceInstructionError("WORKSPACE_INSTRUCTION_NOT_FOUND", {
        id,
      });
    }
    await this.docs.delete({ id: row.id });
    return { id: row.id, removed: true };
  }

  /** 解析某作用域下 enabled=true 的工作区指令（停用文档不计入）。 */
  async resolveFor(
    scopeType: WorkspaceInstructionScopeType,
    scopeId: string,
  ): Promise<WorkspaceInstructionResolution> {
    const nextScopeType = this.requireScopeType(scopeType);
    const nextScopeId = this.requireBoundedText(scopeId, "作用域编号", 128);
    const docs = await this.docs.find({
      where: { scopeType: nextScopeType, scopeId: nextScopeId, enabled: true },
    });
    return this.toResolution(docs);
  }

  /**
   * 按会话加载工作区指令。
   *
   * 作用域推导（workspaceInstructionScopesForSession）：
   *  - 用户级 scopeId = session.createdBy 去掉 `user:` 前缀后的用户名或用户编号；
   *  - 项目级 scopeId = session.contextJson.projectId（也兼容 contextJson.scope 与
   *    scopeJson.projectId）；没有项目上下文就只算用户级。
   * 两作用域文档合并后交给 resolveWorkspaceInstructions 做 user→project 排序与预算裁剪。
   */
  async loadForSession(
    sessionId: string,
    options: ResolveWorkspaceInstructionsOptions = {},
  ): Promise<WorkspaceInstructionLoadResult> {
    const session = await this.sessions.requireById(sessionId);
    const scopes = workspaceInstructionScopesForSession(session);
    const docs: WorkspaceInstructionDoc[] = [];
    for (const scope of scopes) {
      const found = await this.docs.find({
        where: {
          scopeType: scope.scopeType,
          scopeId: scope.scopeId,
          enabled: true,
        },
      });
      docs.push(...found);
    }
    const resolution = this.toResolution(docs, options);
    return {
      ...resolution,
      sessionId: session.id,
      scopes,
      documentIds: docs.map((doc) => doc.id),
    };
  }

  /**
   * Wave 45（W45-4）：面向 `rebuildMessages()` 的运行时指令注入方法。
   *
   * 直接消费已加载的 `session` 对象（零额外 session 表查询），按 `user` / `project`
   * 确定性拼接并按 UTF-8 字节预算裁剪；数据库异常时严格 fail-open 返回空块并记告警日志。
   */
  async resolveInstructionPromptBlock(
    session: WorkspaceInstructionSessionLike | null | undefined,
    options: ResolveWorkspaceInstructionsOptions = {},
  ): Promise<InstructionPromptBlockResult> {
    if (!session) {
      return { block: null, sha256: null, matchedDocIds: [] };
    }
    const scopes = workspaceInstructionScopesForSession(session);
    if (scopes.length === 0) {
      return { block: null, sha256: null, matchedDocIds: [] };
    }
    try {
      const docs: WorkspaceInstructionDoc[] = [];
      for (const scope of scopes) {
        const found = await this.docs.find({
          where: {
            scopeType: scope.scopeType,
            scopeId: scope.scopeId,
            enabled: true,
          },
        });
        docs.push(...found);
      }
      return buildInstructionPromptBlock(docs, options);
    } catch (error) {
      this.logger.warn(
        `工作区指令读取失败（已 fail-open 跳过注入）：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return { block: null, sha256: null, matchedDocIds: [] };
    }
  }

  private async findExact(
    scopeType: WorkspaceInstructionScopeType,
    scopeId: string,
    path: string,
  ): Promise<WorkspaceInstructionDoc | null> {
    return this.docs.findOne({ where: { scopeType, scopeId, path } });
  }

  private toResolution(
    docs: WorkspaceInstructionDoc[],
    options: ResolveWorkspaceInstructionsOptions = {},
  ): WorkspaceInstructionResolution {
    const resolved = resolveWorkspaceInstructions(docs, options);
    return {
      text: resolved.text,
      block: buildWorkspaceInstructionBlock(docs, options),
      contentHash: resolved.text ? sha256Content(resolved.text) : null,
      included: resolved.included,
      dropped: resolved.dropped,
      truncated: resolved.truncated,
    };
  }

  private requireScopeType(value: unknown): WorkspaceInstructionScopeType {
    if (
      typeof value === "string" &&
      (WORKSPACE_INSTRUCTION_SCOPE_TYPES as readonly string[]).includes(value)
    ) {
      return value as WorkspaceInstructionScopeType;
    }
    throw workspaceInstructionError("WORKSPACE_INSTRUCTION_INVALID_SCOPE", {
      scopeType: String(value ?? ""),
    });
  }

  private requireBoundedText(
    value: unknown,
    label: string,
    maxLength: number,
  ): string {
    if (typeof value !== "string" || !value.trim()) {
      throw workspaceInstructionError(
        "WORKSPACE_INSTRUCTION_INVALID_ARGUMENT",
        {
          detail: `${label}不能为空`,
        },
      );
    }
    const trimmed = value.trim();
    if (trimmed.length > maxLength) {
      throw workspaceInstructionError(
        "WORKSPACE_INSTRUCTION_INVALID_ARGUMENT",
        {
          detail: `${label}长度超过 ${maxLength} 个字符`,
        },
      );
    }
    return trimmed;
  }

  private assertCanWrite(viewer: AuthUser | null | undefined): void {
    if (viewer === undefined) return;
    if (viewer && viewer.role === UserRole.ADMIN) return;
    throw workspaceInstructionError("WORKSPACE_INSTRUCTION_FORBIDDEN");
  }
}
