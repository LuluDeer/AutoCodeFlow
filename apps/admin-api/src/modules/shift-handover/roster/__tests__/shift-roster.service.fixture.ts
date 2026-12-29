import { randomUUID } from "node:crypto";
import type { DataSource, Repository } from "typeorm";

import type { RequestUser } from "../../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../../audit/audit.service";
import type { ProjectMember } from "../../../project/entities/project-member.entity";
import { UserRole } from "../../../users/entities/user.entity";
import type { EmployeeShiftHandoffBrief } from "../entities/employee-shift-handoff-brief.entity";
import type { EmployeeShiftRoster } from "../entities/employee-shift-roster.entity";
import { ShiftRosterService } from "../shift-roster.service";

export const DEFAULT_PROJECT_ID = "00000000-0000-0000-0000-000000000000";
export const PROJECT_A = "11111111-1111-4111-8111-111111111111";
export const PROJECT_B = "22222222-2222-4222-8222-222222222222";
export const EMP_ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const EMP_BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

export const ADMIN_USER = {
  id: 1,
  username: "ops-admin",
  email: "ops-admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
} satisfies RequestUser;

export const REGULAR_USER = {
  id: 42,
  username: "sre-operator",
  email: "sre-operator@example.com",
  role: UserRole.USER,
  isActive: true,
} satisfies RequestUser;

interface Harness {
  service: ShiftRosterService;
  rostersStore: EmployeeShiftRoster[];
  briefsStore: EmployeeShiftHandoffBrief[];
  projectMembersStore: Array<{
    projectId: string;
    userId: number;
    role: string;
  }>;
  dataSourceQuery: jest.Mock;
  auditLog: jest.Mock;
}

function matchesWhere<T extends Record<string, unknown>>(
  row: T,
  where: unknown,
): boolean {
  if (!where) return true;
  if (Array.isArray(where)) {
    return where.some((clause) => matchesWhere(row, clause));
  }
  const obj = where as Record<string, unknown>;
  for (const [key, expected] of Object.entries(obj)) {
    if (expected === undefined) continue;
    const actual = row[key];
    if (
      expected &&
      typeof expected === "object" &&
      "_type" in expected &&
      (expected as { _type: unknown })._type === "in" &&
      "_value" in expected &&
      Array.isArray((expected as { _value: unknown })._value)
    ) {
      const values = (expected as { _value: unknown[] })._value;
      if (!values.includes(actual)) return false;
    } else if (actual !== expected) {
      return false;
    }
  }
  return true;
}

export function createHarness(): Harness {
  const rostersStore: EmployeeShiftRoster[] = [];
  const briefsStore: EmployeeShiftHandoffBrief[] = [];
  const projectMembersStore: Array<{
    projectId: string;
    userId: number;
    role: string;
  }> = [];

  const rostersRepo = {
    create: jest.fn((partial: Partial<EmployeeShiftRoster>) => ({
      id: randomUUID(),
      createdAt: new Date("2026-12-27T00:00:00.000Z"),
      updatedAt: new Date("2026-12-27T00:00:00.000Z"),
      ...partial,
    })),
    save: jest.fn(async (entity: EmployeeShiftRoster) => {
      const idx = rostersStore.findIndex((r) => r.id === entity.id);
      const next: EmployeeShiftRoster = {
        ...entity,
        updatedAt: new Date("2026-12-27T01:00:00.000Z"),
      };
      if (idx >= 0) {
        rostersStore[idx] = next;
      } else {
        rostersStore.push(next);
      }
      return next;
    }),
    findOne: jest.fn(
      async (opts: { where: Record<string, unknown> }) =>
        rostersStore.find((r) =>
          matchesWhere(r as unknown as Record<string, unknown>, opts.where),
        ) ?? null,
    ),
    find: jest.fn(async (opts?: { where?: unknown }) =>
      rostersStore.filter((r) =>
        matchesWhere(r as unknown as Record<string, unknown>, opts?.where),
      ),
    ),
    findAndCount: jest.fn(async (opts?: { where?: unknown; take?: number }) => {
      const filtered = rostersStore.filter((r) =>
        matchesWhere(r as unknown as Record<string, unknown>, opts?.where),
      );
      const sliced =
        typeof opts?.take === "number"
          ? filtered.slice(0, opts.take)
          : filtered;
      return [sliced, filtered.length] as [EmployeeShiftRoster[], number];
    }),
    delete: jest.fn(async (criteria: { id: string }) => {
      const idx = rostersStore.findIndex((r) => r.id === criteria.id);
      if (idx >= 0) rostersStore.splice(idx, 1);
      return { affected: idx >= 0 ? 1 : 0 };
    }),
  } as unknown as Repository<EmployeeShiftRoster>;

  const briefsRepo = {
    create: jest.fn((partial: Partial<EmployeeShiftHandoffBrief>) => ({
      id: randomUUID(),
      createdAt: new Date("2026-12-27T06:00:00.000Z"),
      ...partial,
    })),
    save: jest.fn(async (entity: EmployeeShiftHandoffBrief) => {
      briefsStore.push(entity);
      return entity;
    }),
    findAndCount: jest.fn(async (opts?: { where?: unknown; take?: number }) => {
      const filtered = briefsStore.filter((b) =>
        matchesWhere(b as unknown as Record<string, unknown>, opts?.where),
      );
      const sliced =
        typeof opts?.take === "number"
          ? filtered.slice(0, opts.take)
          : filtered;
      return [sliced, filtered.length] as [EmployeeShiftHandoffBrief[], number];
    }),
  } as unknown as Repository<EmployeeShiftHandoffBrief>;

  const projectMembersRepo = {
    find: jest.fn(async (opts?: { where?: { userId?: number } }) => {
      const userId = opts?.where?.userId;
      return projectMembersStore.filter((m) =>
        userId === undefined ? true : m.userId === userId,
      );
    }),
  } as unknown as Repository<ProjectMember>;

  const dataSourceQuery = jest.fn(async (sql: string) => {
    if (sql.includes('FROM "employee"')) {
      return [
        { id: EMP_ALICE, name: "SRE-Alpha" },
        { id: EMP_BOB, name: "SRE-Bravo" },
      ];
    }
    return [];
  });

  const dataSource = {
    query: dataSourceQuery,
  } as unknown as DataSource;

  const auditLog = jest.fn(async () => undefined);
  const auditService = {
    log: auditLog,
  } as unknown as AuditService;

  const service = new ShiftRosterService(
    rostersRepo,
    briefsRepo,
    projectMembersRepo,
    dataSource,
    auditService,
  );

  return {
    service,
    rostersStore,
    briefsStore,
    projectMembersStore,
    dataSourceQuery,
    auditLog,
  };
}
