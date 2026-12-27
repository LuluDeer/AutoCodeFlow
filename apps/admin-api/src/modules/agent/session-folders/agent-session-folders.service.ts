// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1036 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { EntityManager, In, Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { recordOwnershipAssertion } from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AuditService } from "../../audit/audit.service";
import {
  ProjectMember,
  PROJECT_ROLE_RANK,
  isProjectRole,
  type ProjectRole,
} from "../../project/entities/project-member.entity";
import { DEFAULT_PROJECT_ID, Project } from "../../project/project.entity";
import { UserRole } from "../../users/entities/user.entity";
import { AgentSession } from "../entities/agent-session.entity";
import { canAccessAgentSession } from "../runtime/agent-session-ownership";
import type { CreateAgentSessionFolderDto } from "./dto/create-agent-session-folder.dto";
import type {
  AddFolderSessionsDto,
  ListAgentSessionFoldersQueryDto,
} from "./dto/folder-sessions.dto";
import type {
  EffectiveSessionFolderContextDto,
  UpdateAgentSessionFolderContextDto,
} from "./dto/session-folder-context.dto";
import type { UpdateAgentSessionFolderDto } from "./dto/update-agent-session-folder.dto";
import type {
  AgentSessionFolderListDto,
  AgentSessionFolderViewDto,
  FolderSessionsMutationResultDto,
} from "./dto/agent-session-folder-view.dto";
import {
  AGENT_SESSION_FOLDER_MEMORY_MODES,
  AgentSessionFolder,
  SESSION_FOLDER_KB_PREFIX_MAX_LENGTH,
  SESSION_FOLDER_MAX_BOUND_KB_DOCS,
  SESSION_FOLDER_MODEL_REF_MAX_LENGTH,
  SESSION_FOLDER_SYSTEM_PROMPT_MAX_LENGTH,
  SESSION_FOLDER_WORKING_DIR_MAX_LENGTH,
  type AgentSessionFolderMemoryMode,
  type AgentSessionFolderScope,
} from "./entities/agent-session-folder.entity";
import { AgentSessionFolderItem } from "./entities/agent-session-folder-item.entity";
import { SessionFolderErrors } from "./session-folders.errors";

/** 单用户个人私有文件夹数量上限。 */
export const MAX_PRIVATE_FOLDERS_PER_USER = 50;

/** `@WriteGuard` 对应的资源域名称（与控制器声明逐字一致）。 */
export const SESSION_FOLDERS_WRITE_GUARD_RESOURCE = "agent-session-folders";

/**
 * 会话启动 / 消费侧解析文件夹可继承上下文所需的最小访问者视图
 * （与 `AuthUser` 结构完全兼容，便于会话创建与运行时无缝复用）。
 */
export interface SessionFolderContextViewer {
  id: number;
  role?: UserRole | string;
}

/** 色标白名单：十六进制色值或简单语义 token，阻止样式/脚本注入。 */
const SAFE_COLOR_RE = /^[#a-zA-Z0-9_-]{1,24}$/;

/** 图标非法字符（控制字符及 HTML 敏感符号），兼容图标名与常用表情。 */
const UNSAFE_ICON_RE = /[\u0000-\u001f\u007f<>'"`\\]/;

/** 控制字符（含 NUL、回车换行与不可见控制码）。 */
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/** 模型引用非法字符（控制字符、空白及 HTML/注入敏感字符）。 */
const UNSAFE_MODEL_REF_RE = /[\u0000-\u001f\u007f\s<>'"`\\]/;

function isMemoryMode(value: unknown): value is AgentSessionFolderMemoryMode {
  return (
    typeof value === "string" &&
    (AGENT_SESSION_FOLDER_MEMORY_MODES as readonly string[]).includes(value)
  );
}

function hasPathTraversalSegment(rawPath: string): boolean {
  return rawPath.split(/[\\/]/).some((segment) => segment === "..");
}

/** 判断归一化后的文件夹上下文是否存在任意非默认覆盖项。 */
export function computeHasContextOverrides(ctx: {
  systemPromptOverride: string | null;
  boundKbDocIds: readonly string[];
  kbFolderPrefix: string | null;
  defaultModelRef: string | null;
  defaultEmployeeId: string | null;
  defaultExecutorId: string | null;
  defaultWorkingDir: string | null;
  memoryMode: AgentSessionFolderMemoryMode;
}): boolean {
  return (
    ctx.systemPromptOverride !== null ||
    ctx.boundKbDocIds.length > 0 ||
    ctx.kbFolderPrefix !== null ||
    ctx.defaultModelRef !== null ||
    ctx.defaultEmployeeId !== null ||
    ctx.defaultExecutorId !== null ||
    ctx.defaultWorkingDir !== null ||
    ctx.memoryMode !== "inherit"
  );
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as
    { code?: unknown; driverError?: { code?: unknown } } | null | undefined;
  return (e?.code ?? e?.driverError?.code) === "23505";
}

function hasTransactionalManager(
  repo: Repository<AgentSessionFolderItem>,
): repo is Repository<AgentSessionFolderItem> & { manager: EntityManager } {
  const manager = (repo as { manager?: EntityManager }).manager;
  return (
    !!manager &&
    typeof (manager as { transaction?: unknown }).transaction === "function" &&
    typeof (manager as { getRepository?: unknown }).getRepository === "function"
  );
}

/**
 * W44-7（r78 G2）：Agent 会话分组 / 项目文件夹服务。
 *
 * 权限与隔离口径：
 *  - `private` 文件夹严格归属 `ownerUserId`，仅本人可见/可改/可删/可编排会话；
 *    任何非属主访问（含探测性读写）一律同形 404，不泄露存在性。
 *  - `team` 文件夹对团队可见（未绑定项目或绑定默认项目时全员可见；绑定特定项目时对
 *    该项目成员及全局 ADMIN 可见）；重命名/改色/排序/删除仅限属主或 ADMIN（非属主 404）。
 *  - 会话归类与展示一律复核既有 `canAccessAgentSession(user, session, { mode: "read" })`，
 *    不泄露他人不可见会话；删除文件夹只清理映射表，绝不触碰 `agent_sessions`。
 */
@Injectable()
export class AgentSessionFoldersService {
  private readonly logger = new Logger(AgentSessionFoldersService.name);

  constructor(
    @InjectRepository(AgentSessionFolder)
    private readonly folders: Repository<AgentSessionFolder>,
    @InjectRepository(AgentSessionFolderItem)
    private readonly folderItems: Repository<AgentSessionFolderItem>,
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    @InjectRepository(Project)
    private readonly projects: Repository<Project>,
    @InjectRepository(ProjectMember)
    private readonly projectMembers: Repository<ProjectMember>,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  /**
   * 列出当前用户可见的全部文件夹（本人 `private` + 可见 `team`），
   * 并附每个文件夹的 `sessionCount`、`sessionIds` 及顶层 `sessionFolderMap`。
   */
  async list(
    user: AuthUser,
    query?: ListAgentSessionFoldersQueryDto,
  ): Promise<AgentSessionFolderListDto> {
    const scopeFilter = query?.scope;
    const projectFilter = query?.projectId;

    const visibleFolders: AgentSessionFolder[] = [];

    if (!scopeFilter || scopeFilter === "private") {
      const ownPrivate = await this.folders.find({
        where: { ownerUserId: user.id, scope: "private" },
        order: { sortOrder: "ASC", createdAt: "ASC", id: "ASC" },
      });
      visibleFolders.push(...ownPrivate);
    }

    if (!scopeFilter || scopeFilter === "team") {
      const teamRows = await this.folders.find({
        where: { scope: "team" },
        order: { sortOrder: "ASC", createdAt: "ASC", id: "ASC" },
      });
      if (user.role === UserRole.ADMIN) {
        visibleFolders.push(...teamRows);
      } else {
        const memberProjectIds = await this.getUserMemberProjectIds(user.id);
        for (const folder of teamRows) {
          if (this.isTeamFolderVisible(user, folder, memberProjectIds)) {
            visibleFolders.push(folder);
          }
        }
      }
    }

    const filtered = projectFilter
      ? visibleFolders.filter((f) => f.projectId === projectFilter)
      : visibleFolders;

    filtered.sort(compareFolders);

    if (filtered.length === 0) {
      return { items: [], sessionFolderMap: {} };
    }

    const folderIds = filtered.map((f) => f.id);
    const rawItems = await this.folderItems.find({
      where: { folderId: In(folderIds) },
      order: { addedAt: "DESC", id: "ASC" },
    });

    const readableSessionIds = await this.resolveReadableSessionIds(
      user,
      rawItems.map((item) => item.sessionId),
    );

    const sessionsByFolder = new Map<string, string[]>();
    const sessionFolderMap: Record<string, string[]> = {};

    for (const item of rawItems) {
      if (!readableSessionIds.has(item.sessionId)) continue;
      let list = sessionsByFolder.get(item.folderId);
      if (!list) {
        list = [];
        sessionsByFolder.set(item.folderId, list);
      }
      list.push(item.sessionId);

      const mapped = sessionFolderMap[item.sessionId];
      if (!mapped) {
        sessionFolderMap[item.sessionId] = [item.folderId];
      } else if (!mapped.includes(item.folderId)) {
        mapped.push(item.folderId);
      }
    }

    return {
      items: filtered.map((folder) =>
        this.toView(folder, sessionsByFolder.get(folder.id) ?? []),
      ),
      sessionFolderMap,
    };
  }

  /** 创建文件夹（支持初始化可继承工作区上下文）；私有文件夹单用户上限 50 个。 */
  async create(
    user: AuthUser,
    dto: CreateAgentSessionFolderDto,
  ): Promise<AgentSessionFolderViewDto> {
    const name = this.normalizeName(dto.name);
    const scope: AgentSessionFolderScope = dto.scope ?? "private";
    const color = this.normalizeColor(dto.color);
    const icon = this.normalizeIcon(dto.icon);
    const projectId = dto.projectId ?? null;
    const systemPromptOverride = this.normalizeSystemPromptOverride(
      dto.systemPromptOverride,
    );
    const boundKbDocIds = this.normalizeBoundKbDocIds(dto.boundKbDocIds);
    const kbFolderPrefix = this.normalizeKbFolderPrefix(dto.kbFolderPrefix);
    const defaultModelRef = this.normalizeModelRef(dto.defaultModelRef);
    const defaultEmployeeId = this.normalizeOptionalUuid(
      dto.defaultEmployeeId,
      "defaultEmployeeId",
    );
    const defaultExecutorId = this.normalizeOptionalUuid(
      dto.defaultExecutorId,
      "defaultExecutorId",
    );
    const defaultWorkingDir = this.normalizeWorkingDir(dto.defaultWorkingDir);
    const memoryMode = this.normalizeMemoryMode(dto.memoryMode);

    let existingCount: number | null = null;
    if (scope === "private") {
      existingCount = await this.folders.count({
        where: { ownerUserId: user.id, scope: "private" },
      });
      if (existingCount >= MAX_PRIVATE_FOLDERS_PER_USER) {
        throw SessionFolderErrors.limitExceeded(MAX_PRIVATE_FOLDERS_PER_USER);
      }
    }

    if (projectId !== null) {
      await this.assertCanBindProject(user, projectId, scope);
    }

    const sortOrder =
      dto.sortOrder !== undefined
        ? dto.sortOrder
        : existingCount !== null
          ? existingCount
          : await this.folders.count({
              where: { ownerUserId: user.id, scope },
            });

    const entity = this.folders.create({
      ownerUserId: user.id,
      projectId,
      scope,
      name,
      color,
      icon,
      sortOrder,
      systemPromptOverride,
      boundKbDocIds,
      kbFolderPrefix,
      defaultModelRef,
      defaultEmployeeId,
      defaultExecutorId,
      defaultWorkingDir,
      memoryMode,
    });
    await this.folders.insert(entity);
    const saved = await this.folders.findOneOrFail({
      where: { id: entity.id },
    });

    const view = this.toView(saved, []);
    await this.writeAudit(user, "agent_session_folder.create", saved.id, {
      scope: saved.scope,
      projectId: saved.projectId,
      name: saved.name,
      memoryMode: view.memoryMode,
      hasContextOverrides: view.hasContextOverrides,
    });

    return view;
  }

  /** 更新文件夹元信息及可选可继承上下文（仅属主或 ADMIN，非属主 404）。 */
  async update(
    user: AuthUser,
    id: string,
    dto: UpdateAgentSessionFolderDto,
  ): Promise<AgentSessionFolderViewDto> {
    const folder = await this.folders.findOne({ where: { id } });
    if (!folder) throw SessionFolderErrors.notFound();
    this.assertCanManageFolder(user, folder);

    const patch: Partial<AgentSessionFolder> = {};
    if (dto.name !== undefined) {
      patch.name = this.normalizeName(dto.name);
    }
    if (dto.color !== undefined) {
      patch.color = this.normalizeColor(dto.color);
    }
    if (dto.icon !== undefined) {
      patch.icon = this.normalizeIcon(dto.icon);
    }
    if (dto.sortOrder !== undefined) {
      patch.sortOrder = dto.sortOrder;
    }
    if (dto.projectId !== undefined) {
      if (dto.projectId !== null) {
        await this.assertCanBindProject(user, dto.projectId, folder.scope);
      }
      patch.projectId = dto.projectId;
    }

    Object.assign(patch, this.buildContextPatch(dto));

    if (Object.keys(patch).length > 0) {
      await this.folders.update(
        { id: folder.id, ownerUserId: folder.ownerUserId },
        patch,
      );
    }

    const updated =
      (await this.folders.findOne({ where: { id: folder.id } })) ?? folder;
    const sessionIds = await this.listVisibleSessionIdsInFolder(
      user,
      folder.id,
    );

    await this.writeAudit(user, "agent_session_folder.update", folder.id, {
      fields: Object.keys(patch),
    });

    return this.toView(updated, sessionIds);
  }

  /**
   * 专用上下文配置更新入口（`PATCH /agent/session-folders/:id/context`）：
   * 仅属主（私有）或属主 / ADMIN（团队）可编辑，写专用审计日志（不落敏感长提示词原文）。
   */
  async updateContext(
    user: AuthUser,
    id: string,
    dto: UpdateAgentSessionFolderContextDto,
  ): Promise<AgentSessionFolderViewDto> {
    const folder = await this.folders.findOne({ where: { id } });
    if (!folder) throw SessionFolderErrors.notFound();
    this.assertCanManageFolder(user, folder);

    const patch = this.buildContextPatch(dto);
    if (Object.keys(patch).length > 0) {
      await this.folders.update(
        { id: folder.id, ownerUserId: folder.ownerUserId },
        patch,
      );
    }

    const updated =
      (await this.folders.findOne({ where: { id: folder.id } })) ?? folder;
    const sessionIds = await this.listVisibleSessionIdsInFolder(
      user,
      folder.id,
    );
    const view = this.toView(updated, sessionIds);

    await this.writeAudit(
      user,
      "agent_session_folder.update_context",
      folder.id,
      {
        fields: Object.keys(patch),
        memoryMode: view.memoryMode,
        boundKbDocCount: view.boundKbDocIds.length,
        hasSystemPromptOverride: view.systemPromptOverride !== null,
        hasContextOverrides: view.hasContextOverrides,
      },
    );

    return view;
  }

  /**
   * 获取指定文件夹的解析后可继承上下文快照（HTTP 读面，复用 `resolveFolderContextForSession`）。
   */
  async getEffectiveContext(
    user: AuthUser,
    id: string,
  ): Promise<EffectiveSessionFolderContextDto> {
    return this.resolveFolderContextForSession(id, user);
  }

  /**
   * 面向会话创建与运行时的可复用文件夹上下文解析服务：
   *  - 校验属主 / 团队可见性（越权或不存在一律同形 404，杜绝存在性探测）；
   *  - 返回受治理的可继承上下文快照，其中 `systemPromptOverride` 仅作追加指令层、
   *    永不覆盖平台管理员安全护栏。
   */
  async resolveFolderContextForSession(
    folderId: string,
    viewer: SessionFolderContextViewer,
  ): Promise<EffectiveSessionFolderContextDto> {
    if (!isUuidShape(folderId)) {
      throw SessionFolderErrors.notFound();
    }
    const folder = await this.folders.findOne({ where: { id: folderId } });
    if (!folder) throw SessionFolderErrors.notFound();
    await this.assertCanReadFolder(viewer, folder);
    return this.toEffectiveContext(folder);
  }

  /** 删除文件夹：只解除文件夹与会话的映射，绝不删会话本体。 */
  async remove(user: AuthUser, id: string): Promise<void> {
    const folder = await this.folders.findOne({ where: { id } });
    if (!folder) throw SessionFolderErrors.notFound();
    this.assertCanManageFolder(user, folder);

    await this.folderItems.delete({ folderId: folder.id });
    await this.folders.delete({
      id: folder.id,
      ownerUserId: folder.ownerUserId,
    });

    await this.writeAudit(user, "agent_session_folder.delete", folder.id, {
      scope: folder.scope,
      name: folder.name,
    });
  }

  /** 批量放入会话（可选 `moveFromFolderId` 支持拖拽移动），幂等去重。 */
  async addSessions(
    user: AuthUser,
    folderId: string,
    dto: AddFolderSessionsDto,
  ): Promise<FolderSessionsMutationResultDto> {
    const target = await this.folders.findOne({ where: { id: folderId } });
    if (!target) throw SessionFolderErrors.notFound();
    await this.assertCanMutateFolderItems(user, target);

    const sourceFolderId =
      dto.moveFromFolderId && dto.moveFromFolderId !== target.id
        ? dto.moveFromFolderId
        : null;
    if (sourceFolderId) {
      const source = await this.folders.findOne({
        where: { id: sourceFolderId },
      });
      if (!source) throw SessionFolderErrors.notFound();
      await this.assertCanMutateFolderItems(user, source);
    }

    const uniqueSessionIds = [...new Set(dto.sessionIds)];
    if (uniqueSessionIds.length === 0) {
      throw SessionFolderErrors.invalid("sessionIds 不能为空");
    }

    await this.assertAllSessionsReadable(user, uniqueSessionIds);

    const executeMutation = async (
      itemsRepo: Repository<AgentSessionFolderItem>,
      queryFn?: (sql: string) => Promise<unknown>,
    ): Promise<{ addedCount: number; removedFromSourceCount: number }> => {
      const existing = await itemsRepo.find({
        where: { folderId: target.id, sessionId: In(uniqueSessionIds) },
      });
      const existingSet = new Set(existing.map((row) => row.sessionId));

      let addedCount = 0;
      let spIndex = 0;
      for (const sessionId of uniqueSessionIds) {
        if (existingSet.has(sessionId)) continue;
        const row = itemsRepo.create({
          folderId: target.id,
          sessionId,
          addedBy: user.id,
        });
        const spName = queryFn ? `sp_folder_item_${++spIndex}` : null;
        if (spName && queryFn) {
          await queryFn(`SAVEPOINT ${spName}`);
        }
        try {
          await itemsRepo.insert(row);
          if (spName && queryFn) {
            await queryFn(`RELEASE SAVEPOINT ${spName}`);
          }
          addedCount += 1;
        } catch (err) {
          if (spName && queryFn) {
            await queryFn(`ROLLBACK TO SAVEPOINT ${spName}`);
          }
          if (!isUniqueViolation(err)) throw err;
        }
      }

      let removedFromSourceCount = 0;
      if (sourceFolderId) {
        const deleted = await itemsRepo.delete({
          folderId: sourceFolderId,
          sessionId: In(uniqueSessionIds),
        });
        removedFromSourceCount = deleted.affected ?? 0;
      }

      return { addedCount, removedFromSourceCount };
    };

    const { addedCount, removedFromSourceCount } = hasTransactionalManager(
      this.folderItems,
    )
      ? await this.folderItems.manager.transaction(async (em) =>
          executeMutation(
            em.getRepository(AgentSessionFolderItem),
            typeof em.query === "function"
              ? (sql: string) => em.query(sql)
              : undefined,
          ),
        )
      : await executeMutation(this.folderItems);

    const sessionIds = await this.listVisibleSessionIdsInFolder(
      user,
      target.id,
    );

    await this.writeAudit(
      user,
      "agent_session_folder.add_sessions",
      target.id,
      {
        requestedCount: uniqueSessionIds.length,
        addedCount,
        moveFromFolderId: sourceFolderId,
        removedFromSourceCount,
      },
    );

    return {
      folderId: target.id,
      addedCount,
      movedFromFolderId: sourceFolderId,
      removedFromSourceCount,
      sessionCount: sessionIds.length,
      sessionIds,
    };
  }

  /** 从文件夹移出单条会话（只删关联行，绝不删会话本身）。 */
  async removeSession(
    user: AuthUser,
    folderId: string,
    sessionId: string,
  ): Promise<void> {
    const folder = await this.folders.findOne({ where: { id: folderId } });
    if (!folder) throw SessionFolderErrors.notFound();

    await this.assertCanRemoveSessionFromFolder(user, folder, sessionId);

    await this.folderItems.delete({ folderId: folder.id, sessionId });

    await this.writeAudit(
      user,
      "agent_session_folder.remove_session",
      folder.id,
      { sessionId },
    );
  }

  // ── 权限与可见性判定 ───────────────────────────────────────────────────

  /**
   * 文件夹只读/继承权限判定（用于有效上下文读取与会话启动继承）：
   * - `private`：严格仅属主本人，非属主（含 ADMIN）一律同形 404；
   * - `team`：属主、全局 ADMIN、全团队/默认项目文件夹放行；绑定特定项目时需为该项目成员。
   */
  private async assertCanReadFolder(
    viewer: SessionFolderContextViewer,
    folder: AgentSessionFolder,
  ): Promise<void> {
    if (
      !viewer ||
      typeof viewer.id !== "number" ||
      !Number.isFinite(viewer.id)
    ) {
      throw SessionFolderErrors.notFound();
    }

    if (folder.scope === "private") {
      if (folder.ownerUserId !== viewer.id) {
        throw SessionFolderErrors.notFound();
      }
      return;
    }

    if (folder.ownerUserId === viewer.id || viewer.role === UserRole.ADMIN) {
      return;
    }

    if (folder.projectId === null || folder.projectId === DEFAULT_PROJECT_ID) {
      return;
    }

    const role = await this.resolveProjectRole(viewer.id, folder.projectId);
    if (!role) {
      throw SessionFolderErrors.notFound();
    }
  }

  /**
   * 文件夹元数据管理权限（重命名 / 改色 / 排序 / 上下文编辑 / 删除）：
   * - `private`：严格仅属主本人，他人一律同形 404；
   * - `team`：仅属主或全局 ADMIN，非属主一律同形 404。
   */
  private assertCanManageFolder(
    user: AuthUser,
    folder: AgentSessionFolder,
  ): void {
    if (folder.scope === "private") {
      if (folder.ownerUserId !== user.id) {
        throw SessionFolderErrors.notFound();
      }
      recordOwnershipAssertion("agent-session-folders", "write");
      return;
    }

    if (folder.ownerUserId === user.id || user.role === UserRole.ADMIN) {
      recordOwnershipAssertion("agent-session-folders", "write");
      return;
    }

    throw SessionFolderErrors.notFound();
  }

  /**
   * 向文件夹放入/移动会话的权限校验：
   * - `private`：仅属主本人（非属主 404）；
   * - `team`：属主 / ADMIN 放行；绑定特定项目时需为项目 `editor`/`admin`；
   *   未绑定项目或默认项目时，非显式 `viewer` 的登录成员可协同归类自己可见的会话。
   */
  private async assertCanMutateFolderItems(
    user: AuthUser,
    folder: AgentSessionFolder,
  ): Promise<void> {
    if (folder.scope === "private") {
      if (folder.ownerUserId !== user.id) {
        throw SessionFolderErrors.notFound();
      }
      recordOwnershipAssertion("agent-session-folders", "write");
      return;
    }

    if (folder.ownerUserId === user.id || user.role === UserRole.ADMIN) {
      recordOwnershipAssertion("agent-session-folders", "write");
      return;
    }

    if (folder.projectId !== null) {
      const role = await this.resolveProjectRole(user.id, folder.projectId);
      if (folder.projectId === DEFAULT_PROJECT_ID) {
        if (role === "viewer") {
          throw SessionFolderErrors.notFound();
        }
      } else if (!this.hasAtLeastRole(role, "editor")) {
        throw SessionFolderErrors.notFound();
      }
    }

    recordOwnershipAssertion("agent-session-folders", "write");
  }

  /**
   * 从文件夹移出会话的权限校验：
   * - `private`：仅属主本人；
   * - `team`：属主 / ADMIN / 项目 `editor`/`admin` 可移出任意条；
   *   普通协作团队成员可移出自己添加的或自己可读的会话映射，防止越权清理他人条目。
   */
  private async assertCanRemoveSessionFromFolder(
    user: AuthUser,
    folder: AgentSessionFolder,
    sessionId: string,
  ): Promise<void> {
    if (folder.scope === "private") {
      if (folder.ownerUserId !== user.id) {
        throw SessionFolderErrors.notFound();
      }
      recordOwnershipAssertion("agent-session-folders", "write");
      return;
    }

    if (folder.ownerUserId === user.id || user.role === UserRole.ADMIN) {
      recordOwnershipAssertion("agent-session-folders", "write");
      return;
    }

    if (folder.projectId !== null) {
      const role = await this.resolveProjectRole(user.id, folder.projectId);
      if (folder.projectId !== DEFAULT_PROJECT_ID) {
        if (!this.hasAtLeastRole(role, "editor")) {
          throw SessionFolderErrors.notFound();
        }
        recordOwnershipAssertion("agent-session-folders", "write");
        return;
      }
      if (role === "viewer") {
        throw SessionFolderErrors.notFound();
      }
    }

    const existing = await this.folderItems.findOne({
      where: { folderId: folder.id, sessionId },
    });
    if (existing && existing.addedBy !== user.id) {
      const session = await this.sessions.findOne({
        where: { id: sessionId },
        select: { id: true, createdBy: true, assignedToUserId: true },
      });
      if (!session || !canAccessAgentSession(user, session, { mode: "read" })) {
        throw SessionFolderErrors.notFound();
      }
    }

    recordOwnershipAssertion("agent-session-folders", "write");
  }

  private isTeamFolderVisible(
    user: AuthUser,
    folder: AgentSessionFolder,
    memberProjectIds: ReadonlySet<string>,
  ): boolean {
    if (folder.ownerUserId === user.id) return true;
    if (folder.projectId === null || folder.projectId === DEFAULT_PROJECT_ID) {
      return true;
    }
    return memberProjectIds.has(folder.projectId);
  }

  private async assertCanBindProject(
    user: AuthUser,
    projectId: string,
    scope: AgentSessionFolderScope,
  ): Promise<void> {
    const project = await this.projects.findOne({ where: { id: projectId } });
    if (!project) {
      throw SessionFolderErrors.projectNotFound();
    }
    if (user.role === UserRole.ADMIN) return;

    const role = await this.resolveProjectRole(user.id, projectId);
    if (projectId === DEFAULT_PROJECT_ID) {
      if (scope === "team" && role === "viewer") {
        throw SessionFolderErrors.projectNotFound();
      }
      return;
    }

    const requiredRole: ProjectRole = scope === "team" ? "editor" : "viewer";
    if (!this.hasAtLeastRole(role, requiredRole)) {
      throw SessionFolderErrors.projectNotFound();
    }
  }

  private async getUserMemberProjectIds(userId: number): Promise<Set<string>> {
    const rows = await this.projectMembers.find({ where: { userId } });
    return new Set(rows.map((r) => r.projectId));
  }

  private async resolveProjectRole(
    userId: number,
    projectId: string,
  ): Promise<ProjectRole | null> {
    const row = await this.projectMembers.findOne({
      where: { projectId, userId },
    });
    return row && isProjectRole(row.role) ? row.role : null;
  }

  private hasAtLeastRole(
    role: ProjectRole | null,
    minRole: ProjectRole,
  ): boolean {
    if (!role || !isProjectRole(role)) return false;
    return PROJECT_ROLE_RANK[role] >= PROJECT_ROLE_RANK[minRole];
  }

  private async assertAllSessionsReadable(
    user: AuthUser,
    sessionIds: string[],
  ): Promise<void> {
    const rows = await this.sessions.find({
      where: { id: In(sessionIds) },
      select: { id: true, createdBy: true, assignedToUserId: true },
    });
    const byId = new Map(rows.map((s) => [s.id, s]));
    for (const sid of sessionIds) {
      const session = byId.get(sid);
      if (!session || !canAccessAgentSession(user, session, { mode: "read" })) {
        throw SessionFolderErrors.sessionNotFound();
      }
    }
  }

  private async resolveReadableSessionIds(
    user: AuthUser,
    rawIds: string[],
  ): Promise<Set<string>> {
    const unique = [...new Set(rawIds)];
    if (unique.length === 0) return new Set();
    const rows = await this.sessions.find({
      where: { id: In(unique) },
      select: { id: true, createdBy: true, assignedToUserId: true },
    });
    const readable = new Set<string>();
    for (const row of rows) {
      if (canAccessAgentSession(user, row, { mode: "read" })) {
        readable.add(row.id);
      }
    }
    return readable;
  }

  private async listVisibleSessionIdsInFolder(
    user: AuthUser,
    folderId: string,
  ): Promise<string[]> {
    const items = await this.folderItems.find({
      where: { folderId },
      order: { addedAt: "DESC", id: "ASC" },
    });
    if (items.length === 0) return [];
    const readable = await this.resolveReadableSessionIds(
      user,
      items.map((i) => i.sessionId),
    );
    return items.map((i) => i.sessionId).filter((sid) => readable.has(sid));
  }

  // ── 字段归一化与审计 ───────────────────────────────────────────────────

  private normalizeName(raw: string): string {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) {
      throw SessionFolderErrors.invalid("文件夹名称不能为空");
    }
    if (trimmed.length > 80) {
      throw SessionFolderErrors.invalid("文件夹名称不能超过 80 个字符");
    }
    return trimmed;
  }

  private normalizeColor(raw: string | null | undefined): string | null {
    if (raw === undefined || raw === null) return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (!SAFE_COLOR_RE.test(trimmed)) {
      throw SessionFolderErrors.invalid("色标格式不合法");
    }
    return trimmed;
  }

  private normalizeIcon(raw: string | null | undefined): string | null {
    if (raw === undefined || raw === null) return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > 40 || UNSAFE_ICON_RE.test(trimmed)) {
      throw SessionFolderErrors.invalid("图标标识格式不合法");
    }
    return trimmed;
  }

  private buildContextPatch(
    dto: UpdateAgentSessionFolderContextDto,
  ): Partial<AgentSessionFolder> {
    const patch: Partial<AgentSessionFolder> = {};
    if (dto.systemPromptOverride !== undefined) {
      patch.systemPromptOverride = this.normalizeSystemPromptOverride(
        dto.systemPromptOverride,
      );
    }
    if (dto.boundKbDocIds !== undefined) {
      patch.boundKbDocIds = this.normalizeBoundKbDocIds(dto.boundKbDocIds);
    }
    if (dto.kbFolderPrefix !== undefined) {
      patch.kbFolderPrefix = this.normalizeKbFolderPrefix(dto.kbFolderPrefix);
    }
    if (dto.defaultModelRef !== undefined) {
      patch.defaultModelRef = this.normalizeModelRef(dto.defaultModelRef);
    }
    if (dto.defaultEmployeeId !== undefined) {
      patch.defaultEmployeeId = this.normalizeOptionalUuid(
        dto.defaultEmployeeId,
        "defaultEmployeeId",
      );
    }
    if (dto.defaultExecutorId !== undefined) {
      patch.defaultExecutorId = this.normalizeOptionalUuid(
        dto.defaultExecutorId,
        "defaultExecutorId",
      );
    }
    if (dto.defaultWorkingDir !== undefined) {
      patch.defaultWorkingDir = this.normalizeWorkingDir(dto.defaultWorkingDir);
    }
    if (dto.memoryMode !== undefined) {
      patch.memoryMode = this.normalizeMemoryMode(dto.memoryMode);
    }
    return patch;
  }

  private normalizeSystemPromptOverride(
    raw: string | null | undefined,
  ): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw SessionFolderErrors.invalid("systemPromptOverride 必须为字符串");
    }
    if (raw.includes("\u0000")) {
      throw SessionFolderErrors.invalid("systemPromptOverride 不能包含空字符");
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > SESSION_FOLDER_SYSTEM_PROMPT_MAX_LENGTH) {
      throw SessionFolderErrors.invalid(
        `systemPromptOverride 不能超过 ${SESSION_FOLDER_SYSTEM_PROMPT_MAX_LENGTH} 个字符`,
      );
    }
    return trimmed;
  }

  private normalizeBoundKbDocIds(
    raw: readonly string[] | null | undefined,
  ): string[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) {
      throw SessionFolderErrors.invalid("boundKbDocIds 必须为 UUID 数组");
    }
    if (raw.length > SESSION_FOLDER_MAX_BOUND_KB_DOCS) {
      throw SessionFolderErrors.invalid(
        `boundKbDocIds 最多绑定 ${SESSION_FOLDER_MAX_BOUND_KB_DOCS} 篇知识库文档`,
      );
    }
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item !== "string") {
        throw SessionFolderErrors.invalid("boundKbDocIds 包含非字符串元素");
      }
      const trimmed = item.trim();
      if (!isUuidShape(trimmed)) {
        throw SessionFolderErrors.invalid("boundKbDocIds 包含非法 UUID");
      }
      const canonical = trimmed.toLowerCase();
      if (!seen.has(canonical)) {
        seen.add(canonical);
        out.push(canonical);
      }
    }
    return out;
  }

  private normalizeKbFolderPrefix(
    raw: string | null | undefined,
  ): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw SessionFolderErrors.invalid("kbFolderPrefix 必须为字符串");
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > SESSION_FOLDER_KB_PREFIX_MAX_LENGTH) {
      throw SessionFolderErrors.invalid(
        `kbFolderPrefix 不能超过 ${SESSION_FOLDER_KB_PREFIX_MAX_LENGTH} 个字符`,
      );
    }
    if (CONTROL_CHAR_RE.test(trimmed) || hasPathTraversalSegment(trimmed)) {
      throw SessionFolderErrors.invalid("kbFolderPrefix 格式不合法");
    }
    return trimmed;
  }

  private normalizeModelRef(raw: string | null | undefined): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw SessionFolderErrors.invalid("defaultModelRef 必须为字符串");
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > SESSION_FOLDER_MODEL_REF_MAX_LENGTH) {
      throw SessionFolderErrors.invalid(
        `defaultModelRef 不能超过 ${SESSION_FOLDER_MODEL_REF_MAX_LENGTH} 个字符`,
      );
    }
    if (UNSAFE_MODEL_REF_RE.test(trimmed)) {
      throw SessionFolderErrors.invalid("defaultModelRef 格式不合法");
    }
    return trimmed;
  }

  private normalizeOptionalUuid(
    raw: string | null | undefined,
    fieldName: string,
  ): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw SessionFolderErrors.invalid(`${fieldName} 必须为 UUID 字符串`);
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (!isUuidShape(trimmed)) {
      throw SessionFolderErrors.invalid(`${fieldName} 必须为合法 UUID`);
    }
    return trimmed.toLowerCase();
  }

  private normalizeWorkingDir(raw: string | null | undefined): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw SessionFolderErrors.invalid("defaultWorkingDir 必须为字符串");
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > SESSION_FOLDER_WORKING_DIR_MAX_LENGTH) {
      throw SessionFolderErrors.invalid(
        `defaultWorkingDir 不能超过 ${SESSION_FOLDER_WORKING_DIR_MAX_LENGTH} 个字符`,
      );
    }
    if (CONTROL_CHAR_RE.test(trimmed) || hasPathTraversalSegment(trimmed)) {
      throw SessionFolderErrors.invalid("defaultWorkingDir 格式不合法");
    }
    return trimmed;
  }

  private normalizeMemoryMode(
    raw: AgentSessionFolderMemoryMode | null | undefined,
  ): AgentSessionFolderMemoryMode {
    if (raw === undefined || raw === null) return "inherit";
    if (!isMemoryMode(raw)) {
      throw SessionFolderErrors.invalid(
        "memoryMode 仅支持 inherit / folder_only / disabled",
      );
    }
    return raw;
  }

  private extractNormalizedStoredContext(folder: AgentSessionFolder): {
    systemPromptOverride: string | null;
    boundKbDocIds: string[];
    kbFolderPrefix: string | null;
    defaultModelRef: string | null;
    defaultEmployeeId: string | null;
    defaultExecutorId: string | null;
    defaultWorkingDir: string | null;
    memoryMode: AgentSessionFolderMemoryMode;
    hasContextOverrides: boolean;
  } {
    const systemPromptOverride =
      typeof folder.systemPromptOverride === "string" &&
      folder.systemPromptOverride.trim().length > 0
        ? folder.systemPromptOverride
            .trim()
            .slice(0, SESSION_FOLDER_SYSTEM_PROMPT_MAX_LENGTH)
        : null;
    const boundKbDocIds = Array.isArray(folder.boundKbDocIds)
      ? folder.boundKbDocIds
          .filter(
            (id): id is string => typeof id === "string" && isUuidShape(id),
          )
          .slice(0, SESSION_FOLDER_MAX_BOUND_KB_DOCS)
      : [];
    const kbFolderPrefix =
      typeof folder.kbFolderPrefix === "string" &&
      folder.kbFolderPrefix.trim().length > 0
        ? folder.kbFolderPrefix.trim()
        : null;
    const defaultModelRef =
      typeof folder.defaultModelRef === "string" &&
      folder.defaultModelRef.trim().length > 0
        ? folder.defaultModelRef.trim()
        : null;
    const defaultEmployeeId =
      typeof folder.defaultEmployeeId === "string" &&
      isUuidShape(folder.defaultEmployeeId)
        ? folder.defaultEmployeeId
        : null;
    const defaultExecutorId =
      typeof folder.defaultExecutorId === "string" &&
      isUuidShape(folder.defaultExecutorId)
        ? folder.defaultExecutorId
        : null;
    const defaultWorkingDir =
      typeof folder.defaultWorkingDir === "string" &&
      folder.defaultWorkingDir.trim().length > 0
        ? folder.defaultWorkingDir.trim()
        : null;
    const memoryMode: AgentSessionFolderMemoryMode = isMemoryMode(
      folder.memoryMode,
    )
      ? folder.memoryMode
      : "inherit";

    const ctx = {
      systemPromptOverride,
      boundKbDocIds,
      kbFolderPrefix,
      defaultModelRef,
      defaultEmployeeId,
      defaultExecutorId,
      defaultWorkingDir,
      memoryMode,
    };

    return {
      ...ctx,
      hasContextOverrides: computeHasContextOverrides(ctx),
    };
  }

  private toEffectiveContext(
    folder: AgentSessionFolder,
  ): EffectiveSessionFolderContextDto {
    const ctx = this.extractNormalizedStoredContext(folder);
    return {
      folderId: folder.id,
      folderName: folder.name,
      ...ctx,
    };
  }

  private async writeAudit(
    user: AuthUser,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "agent_session_folder",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }

  private toView(
    folder: AgentSessionFolder,
    sessionIds: string[],
  ): AgentSessionFolderViewDto {
    const ctx = this.extractNormalizedStoredContext(folder);
    return {
      id: folder.id,
      ownerUserId: folder.ownerUserId,
      projectId: folder.projectId,
      scope: folder.scope,
      name: folder.name,
      color: folder.color,
      icon: folder.icon,
      sortOrder: folder.sortOrder,
      ...ctx,
      sessionCount: sessionIds.length,
      sessionIds,
      createdAt: folder.createdAt,
      updatedAt: folder.updatedAt,
    };
  }
}

function compareFolders(a: AgentSessionFolder, b: AgentSessionFolder): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  const ta = a.createdAt instanceof Date ? a.createdAt.getTime() : 0;
  const tb = b.createdAt instanceof Date ? b.createdAt.getTime() : 0;
  if (ta !== tb) return ta - tb;
  return a.id.localeCompare(b.id);
}
