import { DataSource } from "typeorm";

import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeGrantRequestService } from "../employee-grant-request.service";
import { EmployeeGrant } from "../entities/employee-grant.entity";
import { EmployeeGrantRequest } from "../entities/employee-grant-request.entity";
import { EmployeeVersion } from "../entities/employee-version.entity";
import { Employee } from "../entities/employee.entity";

/**
 * R347/R350：员工授权申请单测共享假仓储夹具。
 *
 * 从 `employee-grant-request.service.spec.ts` 抽出：申请服务 spec 与批量审批
 * 独立 spec 共用同一套 FakeState / DataSource / 审计替身，避免两处漂移。
 * 该文件不是测试入口，供两个 `.spec.ts` import。
 */

export const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@autoflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};
export const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

export interface FakeState {
  employees: any[];
  versions: any[];
  requests: any[];
  grants: any[];
  users: any[];
}

export function matchWhere(row: any, where: any): boolean {
  for (const [key, cond] of Object.entries(where ?? {})) {
    const inCond = cond as { _value?: unknown[] };
    if (cond && typeof cond === "object" && Array.isArray(inCond._value)) {
      if (!inCond._value.includes(row[key])) return false;
    } else if (row[key] !== cond) {
      return false;
    }
  }
  return true;
}

function sortRows(rows: any[], order: any): any[] {
  const entries = Object.entries(order ?? {});
  return [...rows].sort((a, b) => {
    for (const [key, dir] of entries) {
      const av = a[key];
      const bv = b[key];
      if (av === bv) continue;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      const cmp = av > bv ? 1 : -1;
      return dir === "DESC" ? -cmp : cmp;
    }
    return 0;
  });
}

function makeRepos(state: FakeState) {
  const requestRepo: any = {
    insert: jest.fn(async (row: any) => {
      const now = new Date();
      state.requests.push({ createdAt: now, updatedAt: now, ...row });
      return { identifiers: [{ id: row.id }] };
    }),
    findOne: jest.fn(async ({ where }: any) => {
      return state.requests.find((r) => matchWhere(r, where)) ?? null;
    }),
    findAndCount: jest.fn(async ({ where, order, skip, take }: any) => {
      const rows = sortRows(
        state.requests.filter((r) => matchWhere(r, where)),
        order,
      );
      return [
        rows.slice(skip ?? 0, (skip ?? 0) + (take ?? rows.length)),
        rows.length,
      ];
    }),
    count: jest.fn(async ({ where }: any) => {
      return state.requests.filter((r) => matchWhere(r, where)).length;
    }),
    update: jest.fn(async (where: any, patch: any) => {
      let affected = 0;
      state.requests.forEach((r) => {
        if (matchWhere(r, where)) {
          Object.assign(r, patch);
          affected += 1;
        }
      });
      return { affected };
    }),
  };
  const employeeRepo: any = {
    find: jest.fn(async ({ where }: any) =>
      state.employees.filter((r) => matchWhere(r, where)),
    ),
    findOne: jest.fn(async ({ where }: any) => {
      return state.employees.find((r) => matchWhere(r, where)) ?? null;
    }),
  };
  const versionRepo: any = {
    find: jest.fn(async ({ where }: any) =>
      state.versions.filter((r) => matchWhere(r, where)),
    ),
    findOne: jest.fn(async ({ where }: any) => {
      return state.versions.find((r) => matchWhere(r, where)) ?? null;
    }),
  };
  const grantRepo: any = {
    insert: jest.fn(async (row: any) => {
      state.grants.push({ ...row });
      return { identifiers: [{ id: row.id }] };
    }),
    findOne: jest.fn(async ({ where }: any) => {
      return state.grants.find((r) => matchWhere(r, where)) ?? null;
    }),
    find: jest.fn(async ({ where }: any) =>
      state.grants.filter((r) => matchWhere(r, where)),
    ),
    update: jest.fn(async (where: any, patch: any) => {
      let affected = 0;
      state.grants.forEach((r) => {
        if (matchWhere(r, where)) {
          Object.assign(r, patch);
          affected += 1;
        }
      });
      return { affected };
    }),
  };
  const userRepo: any = {
    find: jest.fn(async ({ where }: any) => {
      const ids = (where.id as any)?.value ?? [];
      return state.users.filter((u) => ids.includes(u.id));
    }),
  };
  return { requestRepo, employeeRepo, versionRepo, grantRepo, userRepo };
}

export function makeService(state: FakeState) {
  const repos = makeRepos(state);
  const managerQuery = jest.fn(async (sql: string) => {
    if (typeof sql === "string" && sql.includes('UPDATE "employee_grant"')) {
      return [[], 0];
    }
    return undefined;
  });
  const manager = {
    query: managerQuery,
    getRepository: (entity: any) => {
      if (entity === EmployeeGrantRequest) return repos.requestRepo;
      if (entity === EmployeeGrant) return repos.grantRepo;
      if (entity === EmployeeVersion) return repos.versionRepo;
      if (entity === Employee) return repos.employeeRepo;
      throw new Error(`unexpected entity ${entity?.name}`);
    },
  };
  const dataSource: any = {
    transaction: jest.fn(async (cb: (m: any) => Promise<unknown>) =>
      cb(manager),
    ),
    getRepository: jest.fn((entity: any) =>
      entity?.name === "User" ? repos.userRepo : repos.grantRepo,
    ),
  };
  const audit = { log: jest.fn(async () => undefined) };
  const service = new EmployeeGrantRequestService(
    repos.requestRepo,
    repos.employeeRepo,
    repos.versionRepo,
    repos.grantRepo,
    dataSource as DataSource,
    audit as any,
  );
  return { service, repos, audit, managerQuery };
}

export function baseState(): FakeState {
  return {
    employees: [
      {
        id: "emp-1",
        name: "财务小美",
        title: "财务",
        avatar: null,
        currentVersionId: "ver-1",
        status: "published",
      },
      {
        id: "emp-2",
        name: "运维小张",
        title: "运维",
        avatar: null,
        currentVersionId: "ver-2",
        status: "published",
      },
    ],
    versions: [
      {
        id: "ver-1",
        employeeId: "emp-1",
        version: 1,
        status: "published",
        capabilitySet: ["finance.read"],
        publishedAt: new Date("2026-12-01T00:00:00Z"),
      },
      {
        id: "ver-2",
        employeeId: "emp-2",
        version: 1,
        status: "published",
        capabilitySet: ["ops.read"],
        publishedAt: new Date("2026-12-01T00:00:00Z"),
      },
    ],
    requests: [],
    grants: [],
    users: [
      { id: 1, username: "admin", email: "admin@autoflow.local" },
      { id: 2, username: "alice", email: "alice@autoflow.local" },
    ],
  };
}

export async function expectCode(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  await expect(promise).rejects.toMatchObject({ errorCode: code });
}
