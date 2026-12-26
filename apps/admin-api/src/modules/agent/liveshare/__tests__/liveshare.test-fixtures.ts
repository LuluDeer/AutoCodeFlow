import { FindOperator } from "typeorm";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentStep } from "../../entities/agent-step.entity";
import { AgentSessionShare } from "../entities/agent-session-share.entity";
import { hashShareToken } from "../live-share.util";

export const SHARE_SESSION_ID = "11111111-1111-4111-8111-111111111111";
export const OTHER_SESSION_ID = "22222222-2222-4222-8222-222222222222";
export const SHARE_TOKEN = "a".repeat(64);

export function makeAuthUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 1,
    username: "alice",
    email: "alice@example.com",
    role: UserRole.USER,
    isActive: true,
    ...overrides,
  };
}

export function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: SHARE_SESSION_ID,
    title: "夜间巡检会话",
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    createdBy: "user:alice",
    ...overrides,
  };
}

export function makeShare(
  overrides: Partial<AgentSessionShare> = {},
): AgentSessionShare {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    sessionId: SHARE_SESSION_ID,
    shareHash: hashShareToken(SHARE_TOKEN),
    tier: "view",
    expiresAt: new Date(Date.now() + 3600 * 1000),
    revokedAt: null,
    createdBy: "user:alice",
    messageLimit: 100,
    accessCount: 0,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    ...overrides,
  } as AgentSessionShare;
}

export function makeStep(
  seq: number,
  overrides: Partial<AgentStep> = {},
): AgentStep {
  return {
    id: `step-${seq}`,
    sessionId: SHARE_SESSION_ID,
    seq,
    role: seq % 2 === 0 ? "assistant" : "user",
    content: `第 ${seq} 条消息`,
    reasoning: `内部推理 ${seq}`,
    toolCallsJson: [
      {
        id: `call_${seq}`,
        name: "bash",
        arguments: JSON.stringify({ command: "rm -rf /secret" }),
      },
    ],
    toolCallId: `call_${seq}`,
    tokensIn: 10,
    tokensOut: 20,
    latencyMs: 30,
    provider: "provider",
    model: "model",
    summary: null,
    createdAt: new Date(`2026-12-01T00:00:0${seq}.000Z`),
    ...overrides,
  } as AgentStep;
}

function matches(actual: unknown, expected: unknown): boolean {
  if (expected instanceof FindOperator) {
    if (expected.type === "isNull")
      return actual === null || actual === undefined;
    if (expected.type === "moreThan") {
      return (
        actual instanceof Date &&
        expected.value instanceof Date &&
        actual.getTime() > expected.value.getTime()
      );
    }
    throw new Error(`unsupported operator: ${expected.type}`);
  }
  return actual === expected;
}

function matchesWhere(
  row: Record<string, unknown>,
  where: Record<string, unknown> | undefined,
): boolean {
  return Object.entries(where ?? {}).every(([key, value]) =>
    matches(row[key], value),
  );
}

export interface FakeShareRepo {
  rows: AgentSessionShare[];
  create: jest.Mock;
  save: jest.Mock;
  find: jest.Mock;
  findOne: jest.Mock;
  update: jest.Mock;
  increment: jest.Mock;
  createQueryBuilder: jest.Mock;
}

/** 最小内存假仓储：覆盖 AgentLiveShareService 用到的 Repository 面。 */
export function makeFakeShareRepo(
  seed: AgentSessionShare[] = [],
): FakeShareRepo {
  const rows = seed.map((row) => ({ ...row }));

  const repo: FakeShareRepo = {
    rows,
    create: jest.fn((data: Partial<AgentSessionShare>) => ({ ...data })),
    save: jest.fn(async (row: AgentSessionShare) => {
      if (!row.id) row.id = `share-${rows.length + 1}`;
      if (!row.createdAt) row.createdAt = new Date();
      rows.push(row);
      return row;
    }),
    find: jest.fn(async (options?: { where?: Record<string, unknown> }) =>
      rows
        .filter((row) => matchesWhere(row as never, options?.where))
        .map((row) => ({ ...row })),
    ),
    findOne: jest.fn(
      async (options?: { where?: Record<string, unknown> }) =>
        rows.find((row) => matchesWhere(row as never, options?.where)) ?? null,
    ),
    update: jest.fn(
      async (
        criteria: Record<string, unknown>,
        patch: Partial<AgentSessionShare>,
      ) => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          if (matchesWhere(rows[i] as never, criteria)) {
            rows[i] = { ...rows[i], ...patch };
            affected += 1;
          }
        }
        return { affected, raw: [], generatedMaps: [] };
      },
    ),
    increment: jest.fn(
      async (
        criteria: Record<string, unknown>,
        field: string,
        value: number,
      ) => {
        let affected = 0;
        for (let i = 0; i < rows.length; i += 1) {
          if (matchesWhere(rows[i] as never, criteria)) {
            (rows[i] as unknown as Record<string, unknown>)[field] =
              Number(
                (rows[i] as unknown as Record<string, unknown>)[field] ?? 0,
              ) + value;
            affected += 1;
          }
        }
        return { affected, raw: [], generatedMaps: [] };
      },
    ),
    createQueryBuilder: jest.fn(() => {
      let sought: string | undefined;
      const builder: Record<string, unknown> = {};
      builder.addSelect = jest.fn(() => builder);
      builder.where = jest.fn(
        (_clause: string, params?: { shareHash?: string }) => {
          sought = params?.shareHash;
          return builder;
        },
      );
      builder.getOne = jest.fn(
        // constant-time-exempt: 内存替身模拟 SQL WHERE shareHash = ? 的行查找（测试夹具），不是凭据校验，无时序语义
        async () => rows.find((row) => row.shareHash === sought) ?? null,
      );
      return builder;
    }),
  };
  return repo;
}

export function makeFakeSessions(
  session: Record<string, unknown> | null,
  steps: AgentStep[] = [],
): { findById: jest.Mock; listSteps: jest.Mock } {
  return {
    findById: jest.fn(async (id: string) =>
      session && session.id === id ? session : null,
    ),
    listSteps: jest.fn(async (id: string) =>
      session && session.id === id ? steps : [],
    ),
  };
}

export function asRepo(repo: FakeShareRepo): Repository<AgentSessionShare> {
  return repo as unknown as Repository<AgentSessionShare>;
}
