import { QueryFailedError } from "typeorm";

/**
 * 内存仓储替身（AGENTS §4.4 第 2 级）：只实现 P2-A 服务用到的
 * findOne / findAndCount / create / save / QueryBuilder 条件更新。
 *
 * 23505 由 `unique(row, rows)` 判定，抛出的错误带 `code` 与 `constraint`，
 * 与 PG 驱动形态一致（服务层靠 `uniqueConstraintName` 归因）。
 */
export interface FakeRepoOptions<T> {
  unique?: (row: T, rows: T[]) => string | null;
}

export interface FakeRepo<T extends Record<string, any>> {
  rows: T[];
  findOne: jest.Mock;
  findAndCount: jest.Mock;
  create: jest.Mock;
  save: jest.Mock;
  update: jest.Mock;
  manager: { query: jest.Mock };
  createQueryBuilder: jest.Mock;
}

function matches(row: Record<string, any>, where?: Record<string, any>) {
  for (const [key, value] of Object.entries(where ?? {})) {
    if (row[key] !== value) return false;
  }
  return true;
}

function duplicateError(constraint: string): QueryFailedError {
  const err = new QueryFailedError("INSERT", [], new Error("duplicate"));
  (err as any).code = "23505";
  (err as any).constraint = constraint;
  return err;
}

function applyPatch(row: Record<string, any>, patch: Record<string, any>) {
  for (const [key, value] of Object.entries(patch)) {
    if (key === "version") row.version = Number(row.version ?? 1) + 1;
    else if (key === "updatedAt") row.updatedAt = new Date();
    else row[key] = value;
  }
}

export function makeFakeRepo<T extends Record<string, any>>(
  rows: T[],
  options: FakeRepoOptions<T> = {},
): FakeRepo<T> {
  let seq = 0;
  const repo: FakeRepo<T> = {
    rows,
    findOne: jest.fn(async ({ where }: any) => {
      return rows.find((row) => matches(row, where)) ?? null;
    }),
    findAndCount: jest.fn(async ({ where, skip = 0, take = 20 }: any) => {
      const matched = rows.filter((row) => matches(row, where));
      matched.sort(
        (a, b) =>
          (b.updatedAt?.getTime?.() ?? 0) - (a.updatedAt?.getTime?.() ?? 0) ||
          String(b.id).localeCompare(String(a.id)),
      );
      return [matched.slice(skip, skip + take), matched.length];
    }),
    create: jest.fn((value: any) => {
      const now = new Date("2026-12-14T00:00:00Z");
      return {
        id: value.id ?? `row-${++seq}`,
        version: value.version ?? 1,
        createdAt: now,
        updatedAt: now,
        ...value,
      };
    }),
    save: jest.fn(async (row: any) => {
      if (options.unique) {
        const constraint = options.unique(row, rows);
        if (constraint) throw duplicateError(constraint);
      }
      const existing = rows.find((r) => r.id === row.id);
      if (existing) Object.assign(existing, row);
      else rows.push(row);
      return row;
    }),
    manager: { query: jest.fn(async () => []) },
    update: jest.fn(async (criteria: any, patch: any) => {
      const id = typeof criteria === "string" ? criteria : criteria?.id;
      const row = rows.find((r) => r.id === id);
      if (!row) return { affected: 0 };
      applyPatch(row, patch);
      return { affected: 1 };
    }),
    createQueryBuilder: jest.fn(() => {
      let patch: Record<string, any> = {};
      let params: Record<string, any> = {};
      const qb: any = {
        update: () => qb,
        set: (value: Record<string, any>) => {
          patch = value;
          return qb;
        },
        where: (_sql: string, value: Record<string, any>) => {
          params = value;
          return qb;
        },
        execute: async () => {
          const row = rows.find((r) => r.id === params.id);
          if (!row) return { affected: 0 };
          if (
            "expectedVersion" in params &&
            row.version !== params.expectedVersion
          ) {
            return { affected: 0 };
          }
          if ("from" in params && row.state !== params.from) {
            return { affected: 0 };
          }
          applyPatch(row, patch);
          return { affected: 1 };
        },
      };
      return qb;
    }),
  };
  return repo;
}

/** 外键/唯一冲突之外的普通错误（用于断言未吞异常）。 */
export function genericDbError(code: string): Error {
  const err = new Error(`pg ${code}`) as Error & { code: string };
  err.code = code;
  return err;
}
