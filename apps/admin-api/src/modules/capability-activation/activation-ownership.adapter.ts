/**
 * R37 C3：ActivationOwnershipPort 的生产装配（DataSource + 复用 ProjectAccessService）。
 *
 * 不在本模块复制项目角色判据：直接实例化 ProjectAccessService，仅取
 * hasProjectRole(userId, projectId, "editor") 这一既有口径（与 artifacts.service
 * 的 projectAccessOf 同款做法，避免 ProjectsModule 与 CapabilityActivationModule
 * 的 DI 依赖环）。sessionId 归属按 createdBy 双形态比对 workbench 既有判据，
 * 查询异常一律 false（fail-closed → 403），不让判定故障变成越权放行。
 */
import type { DataSource } from "typeorm";
import { ProjectAccessService } from "../project/project-access.service";
import { ProjectMember } from "../project/entities/project-member.entity";
import type { ActivationOwnershipPort } from "./activation-ownership.port";

/** agent_sessions.id / sops.id 均为 uuid；非 UUID 不进查询，直接判不属于本人。 */
const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createActivationOwnershipPort(
  ds: DataSource,
): ActivationOwnershipPort {
  return {
    canWriteProject: async (userId, projectId) => {
      try {
        // 延迟取仓储：裁剪部署未注册 ProjectMember 时也不让模块启动崩掉，
        // 而是按 fail-closed（false → 403）处理。
        const access = new ProjectAccessService(
          ds.getRepository(ProjectMember),
        );
        return await access.hasProjectRole(userId, projectId, "editor");
      } catch {
        return false;
      }
    },
    ownsSession: async (userId, username, sessionId) => {
      if (!UUID_SHAPE.test(sessionId)) return false;
      const owners = new Set<string>([`user:${userId}`]);
      if (username) owners.add(`user:${username}`);
      try {
        const sessions: { createdBy: string | null }[] = await ds.query(
          'SELECT "createdBy" FROM agent_sessions WHERE id = $1 LIMIT 1',
          [sessionId],
        );
        if (sessions.length > 0) {
          const by = sessions[0].createdBy;
          return by != null && owners.has(by);
        }
        const sops: { createdBy: string | null }[] = await ds.query(
          'SELECT "createdBy" FROM sops WHERE id = $1 LIMIT 1',
          [sessionId],
        );
        if (sops.length > 0) {
          const by = sops[0].createdBy;
          return by != null && owners.has(by);
        }
        return false;
      } catch {
        return false;
      }
    },
  };
}
