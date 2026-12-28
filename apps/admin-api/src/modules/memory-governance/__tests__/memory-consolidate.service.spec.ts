/**
 * Wave 19 · W19-memory-consolidate 单测（第 2 级：内存替身，不触网 / 不连 PG）。
 *
 * 覆盖：默认配置 / 配置覆盖；decay 公式与 idle 阈值边界；低 vitality 归档边界；
 * dryRun 零写库；近重复合并 supersededById 链与 pin/confidence 优先；
 * maxActiveAtoms 门限；低 confidence + idle GC 边界；status 与审计。
 */
import { PATH_METADATA } from "@nestjs/common/constants";

import { MemoryConsolidateController } from "../memory-consolidate.controller";
import { AddMemoryVitality1790000000341 } from "../../../migrations/1790000000341-AddMemoryVitality";
import {
  DEFAULT_MEMORY_CONSOLIDATE_CONFIG,
  MEMORY_CONSOLIDATE_ENV_KEYS,
  MemoryConsolidateService,
  decayVitality,
  memoryContentSimilarity,
} from "../memory-consolidate.service";
import type { Memory } from "../../memory/entities/memory.entity";

const EMP = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-25T12:00:00.000Z");
const OLD = new Date("2025-01-01T00:00:00.000Z");

function makeRow(over: Partial<Memory> = {}): Memory {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    employeeId: EMP,
    scope: "private",
    ownerUserId: 1,
    teamId: null,
    threadId: null,
    content: "客户偏好使用企业微信同步日程",
    sensitivity: "internal",
    sourceThreadId: null,
    promotedFrom: null,
    ttlAt: null,
    kind: "fact",
    outcome: null,
    sourceType: null,
    sourceId: null,
    tags: null,
    importance: 0.9,
    status: "active",
    supersededById: null,
    lastAccessedAt: OLD,
    accessCount: 0,
    vitality: 1,
    createdAt: OLD,
    updatedAt: OLD,
    ...over,
  } as Memory;
}

interface FakeRepo {
  state: Memory[];
  find: jest.Mock;
  update: jest.Mock;
  repo: { find: jest.Mock; update: jest.Mock };
}

function makeRepo(initial: Memory[]): FakeRepo {
  const state = initial.map((row) => ({ ...row }));
  const find = jest.fn(
    async (opts?: { where?: Record<string, unknown> }): Promise<Memory[]> => {
      const where = opts?.where ?? {};
      return state
        .filter((row) =>
          Object.entries(where).every(
            ([key, value]) =>
              (row as unknown as Record<string, unknown>)[key] === value,
          ),
        )
        .map((row) => ({ ...row }));
    },
  );
  const update = jest.fn(
    async (
      criteria: Record<string, unknown>,
      patch: Record<string, unknown>,
    ) => {
      let affected = 0;
      for (const row of state) {
        const hit = Object.entries(criteria).every(
          ([key, value]) =>
            (row as unknown as Record<string, unknown>)[key] === value,
        );
        if (hit) {
          Object.assign(row, patch);
          affected += 1;
        }
      }
      return { affected };
    },
  );
  return { state, find, update, repo: { find, update } };
}

function makeConfig(
  overrides: Partial<typeof DEFAULT_MEMORY_CONSOLIDATE_CONFIG> = {},
) {
  const values = { ...DEFAULT_MEMORY_CONSOLIDATE_CONFIG, ...overrides };
  return {
    get: jest.fn((key: string) => {
      const pathPrefix = "memory.consolidate.";
      if (key.startsWith(pathPrefix)) {
        const prop = key.slice(pathPrefix.length);
        return (values as unknown as Record<string, unknown>)[prop];
      }
      for (const [prop, envKey] of Object.entries(
        MEMORY_CONSOLIDATE_ENV_KEYS,
      )) {
        if (key === envKey) {
          return (values as unknown as Record<string, unknown>)[prop];
        }
      }
      return undefined;
    }),
  };
}

function makeService(
  initial: Memory[],
  overrides: Partial<typeof DEFAULT_MEMORY_CONSOLIDATE_CONFIG> = {},
) {
  const fake = makeRepo(initial);
  const config = makeConfig(overrides);
  const auditLog = jest.fn(async () => undefined);
  const service = new MemoryConsolidateService(
    fake.repo as never,
    config as never,
    null,
    { log: auditLog } as never,
  );
  return { service, ...fake, config, auditLog };
}

describe("W19 记忆衰减 / 自动整合 / 归档（memory-consolidate）", () => {
  it("迁移 341：memory 加 lastAccessedAt / accessCount / vitality 三列（幂等对称）", async () => {
    const sql: string[] = [];
    const queryRunner = {
      query: jest.fn(async (text: string) => {
        sql.push(text);
      }),
    };
    const migration = new AddMemoryVitality1790000000341();
    expect(migration.name).toBe("AddMemoryVitality1790000000341");
    await migration.up(queryRunner as never);
    expect(sql.join("\n")).toContain(
      'ADD COLUMN IF NOT EXISTS "lastAccessedAt" timestamptz NULL',
    );
    expect(sql.join("\n")).toContain(
      'ADD COLUMN IF NOT EXISTS "accessCount" int NOT NULL DEFAULT 0',
    );
    expect(sql.join("\n")).toContain(
      'ADD COLUMN IF NOT EXISTS "vitality" double precision NOT NULL DEFAULT 1',
    );
    await migration.down(queryRunner as never);
    expect(sql.slice(3).join("\n")).toContain(
      'DROP COLUMN IF EXISTS "vitality"',
    );
  });

  it("默认配置七项与需求口径一致", () => {
    expect(DEFAULT_MEMORY_CONSOLIDATE_CONFIG).toEqual({
      idleMinutes: 30,
      similarityMerge: 0.85,
      decayFactor: 0.92,
      archiveVitality: 0.15,
      maxActiveAtoms: 300,
      gcMinConfidence: 0.55,
      gcIdleDays: 30,
    });
    expect(MEMORY_CONSOLIDATE_ENV_KEYS.decayFactor).toBe(
      "MEMORY_CONSOLIDATE_DECAY_FACTOR",
    );
  });

  it("配置可被 ConfigService 覆盖；非法值回落默认", () => {
    const { service } = makeService([], {
      maxActiveAtoms: 7,
      decayFactor: 0.5,
    });
    const cfg = service.getConfig();
    expect(cfg.maxActiveAtoms).toBe(7);
    expect(cfg.decayFactor).toBe(0.5);
    expect(cfg.archiveVitality).toBe(0.15);

    const bad = makeService([], { similarityMerge: 2 });
    expect(bad.service.getConfig().similarityMerge).toBe(0.85);
  });

  it("decayVitality 公式：vitality *= decayFactor ** days，clamp [0,1]", () => {
    expect(decayVitality(1, 1)).toBe(0.92);
    expect(decayVitality(0.5, 1, 0.92)).toBe(0.46);
    expect(decayVitality(1, 30, 0.92)).toBeCloseTo(0.0819, 3);
    expect(decayVitality(1, 0)).toBe(1);
    expect(decayVitality(-1, 1)).toBe(0);
    expect(decayVitality(1, -3)).toBe(1);
  });

  it("decay()：只衰减超过 idleMinutes 的 active 行，写回 vitality 并带 status 谓词", async () => {
    const stale = makeRow({ id: "stale", vitality: 1 });
    const recent = makeRow({
      id: "recent",
      vitality: 1,
      lastAccessedAt: new Date(NOW.getTime() - 10 * 60_000),
    });
    const { service, update, state } = makeService([stale, recent]);

    const result = await service.decay({ now: NOW });
    expect(result.scanned).toBe(2);
    expect(result.decayed).toBe(1);
    expect(result.candidates[0]).toMatchObject({
      kind: "decay",
      memoryId: "stale",
      vitalityBefore: 1,
      vitalityAfter: 0.92,
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(
      { id: "stale", status: "active" },
      { vitality: 0.92 },
    );
    expect(state.find((r) => r.id === "stale")?.vitality).toBe(0.92);
    expect(state.find((r) => r.id === "recent")?.vitality).toBe(1);
  });

  it("decay() 的 idleMinutes 边界：恰 30 分钟算 idle，差 1 毫秒不算", async () => {
    const atBoundary = makeRow({
      id: "at-boundary",
      lastAccessedAt: new Date(NOW.getTime() - 30 * 60_000),
    });
    const justInside = makeRow({
      id: "just-inside",
      lastAccessedAt: new Date(NOW.getTime() - 30 * 60_000 + 1),
    });
    const { service } = makeService([atBoundary, justInside]);
    const result = await service.decay({ now: NOW });
    expect(result.candidates.map((c) => c.memoryId)).toEqual(["at-boundary"]);
  });

  it("低 vitality 归档阈值边界：<= archiveVitality 归档，略高不归档", async () => {
    const atThreshold = makeRow({
      id: "at-threshold",
      vitality: 0.15,
      lastAccessedAt: NOW,
    });
    const above = makeRow({
      id: "above",
      vitality: 0.1501,
      lastAccessedAt: NOW,
    });
    const { service, update, state } = makeService([atThreshold, above]);

    const result = await service.consolidate({ now: NOW });
    expect(result.counts.archivedLowVitality).toBe(1);
    expect(result.candidates).toContainEqual({
      kind: "archive_low_vitality",
      memoryId: "at-threshold",
      vitality: 0.15,
    });
    expect(state.find((r) => r.id === "at-threshold")?.status).toBe("archived");
    expect(state.find((r) => r.id === "above")?.status).toBe("active");
    expect(update).toHaveBeenCalledWith(
      { id: "at-threshold", status: "active" },
      { status: "archived" },
    );
  });

  it("dryRun：只产 counts/candidates，repo.update 一次都不调，库保持原样", async () => {
    const low = makeRow({ id: "low", vitality: 0.15, lastAccessedAt: NOW });
    const stale = makeRow({ id: "stale", vitality: 0.9 });
    const { service, update, state, auditLog } = makeService([low, stale]);
    const before = state.map((r) => ({ ...r }));

    const result = await service.consolidate({ dryRun: true, now: NOW });
    expect(result.dryRun).toBe(true);
    expect(result.counts.archivedLowVitality).toBe(1);
    expect(result.counts.decayed).toBe(1);
    expect(result.candidates.length).toBeGreaterThan(0);
    expect(update).not.toHaveBeenCalled();
    expect(state).toEqual(before);
    expect(auditLog).not.toHaveBeenCalled();

    const d = await service.decay({ dryRun: true, now: NOW });
    expect(d.decayed).toBe(1);
    expect(update).not.toHaveBeenCalled();
  });

  it("近重复合并：相似度 >=0.85 才合并，保留 importance 高者，低者 supersededById 指向 keep", async () => {
    const keep = makeRow({
      id: "keep",
      importance: 0.9,
      content: "周报需要在每周五下午三点前提交",
    });
    const drop = makeRow({
      id: "drop",
      importance: 0.2,
      content: "周报需要在每周五下午三点前提交材料",
    });
    expect(
      memoryContentSimilarity(keep.content, drop.content),
    ).toBeGreaterThanOrEqual(0.85);
    const { service, state } = makeService([keep, drop], { maxActiveAtoms: 1 });

    const result = await service.consolidate({ now: NOW });
    expect(result.counts.merged).toBe(1);
    expect(result.candidates).toContainEqual({
      kind: "near_duplicate_merge",
      keepId: "keep",
      dropId: "drop",
      similarity: expect.any(Number),
    });
    expect(state.find((r) => r.id === "keep")?.status).toBe("active");
    expect(state.find((r) => r.id === "drop")?.status).toBe("superseded");
    expect(state.find((r) => r.id === "drop")?.supersededById).toBe("keep");
  });

  it("合并 keeper 优先 pin（可选字段），其次 confidence，再 importance/accessCount", async () => {
    const pinned = makeRow({
      id: "pinned",
      importance: 0.1,
      content: "同一个事实被重复记录",
      lastAccessedAt: NOW,
    });
    (pinned as unknown as Record<string, unknown>).pinned = true;
    const normal = makeRow({
      id: "normal",
      importance: 0.9,
      content: "同一个事实被重复记录",
      lastAccessedAt: NOW,
    });
    const { service, state } = makeService([pinned, normal], {
      maxActiveAtoms: 1,
    });
    await service.consolidate({ now: NOW });
    expect(state.find((r) => r.id === "pinned")?.status).toBe("active");
    expect(state.find((r) => r.id === "normal")?.status).toBe("superseded");
    expect(state.find((r) => r.id === "normal")?.supersededById).toBe("pinned");

    const higherConfidence = makeRow({
      id: "high-confidence",
      importance: 0.5,
      content: "同一个事实被重复记录",
      lastAccessedAt: NOW,
    });
    (higherConfidence as unknown as Record<string, unknown>).confidence = 0.99;
    const lowerConfidence = makeRow({
      id: "low-confidence",
      importance: 0.8,
      content: "同一个事实被重复记录",
      lastAccessedAt: NOW,
    });
    const second = makeService([higherConfidence, lowerConfidence], {
      maxActiveAtoms: 1,
    });
    await second.service.consolidate({ now: NOW });
    expect(second.state.find((r) => r.id === "high-confidence")?.status).toBe(
      "active",
    );
    expect(second.state.find((r) => r.id === "low-confidence")?.status).toBe(
      "superseded",
    );
  });

  it("supersededById 可跟随成链：B→A 后 A 又被 D 合并，B→A→D", async () => {
    const a = makeRow({
      id: "a",
      importance: 0.8,
      content: "客户偏好企微日程",
    });
    const b = makeRow({
      id: "b",
      importance: 0.3,
      content: "客户偏好企微日程",
    });
    const { service, state } = makeService([a, b], { maxActiveAtoms: 1 });
    await service.consolidate({ now: NOW });
    expect(state.find((r) => r.id === "b")?.supersededById).toBe("a");

    // 新一轮：更高 priority 的 d 与仍 active 的 a 近重复 → a 被 d supersede。
    const d = makeRow({ id: "d", importance: 1, content: "客户偏好企微日程" });
    state.push({ ...d });
    await service.consolidate({ now: NOW });
    expect(state.find((r) => r.id === "a")?.status).toBe("superseded");
    expect(state.find((r) => r.id === "a")?.supersededById).toBe("d");
    expect(state.find((r) => r.id === "b")?.supersededById).toBe("a");
  });

  it("max_active_atoms：未超过不合并；超过时合并到 <= 上限", async () => {
    const rows = [
      makeRow({
        id: "a",
        importance: 0.9,
        content: "完全相同的记忆内容",
        lastAccessedAt: NOW,
      }),
      makeRow({
        id: "b",
        importance: 0.5,
        content: "完全相同的记忆内容",
        lastAccessedAt: NOW,
      }),
      makeRow({
        id: "c",
        importance: 0.3,
        content: "完全相同的记忆内容",
        lastAccessedAt: NOW,
      }),
    ];
    const noTrigger = makeService(rows, { maxActiveAtoms: 3 });
    const r1 = await noTrigger.service.consolidate({ now: NOW });
    expect(r1.counts.merged).toBe(0);
    expect(noTrigger.state.every((r) => r.status === "active")).toBe(true);

    const triggered = makeService(rows, { maxActiveAtoms: 1 });
    const r2 = await triggered.service.consolidate({ now: NOW });
    expect(r2.counts.merged).toBe(2);
    expect(r2.counts.activeAfter).toBe(1);
    expect(triggered.state.filter((r) => r.status === "active")).toHaveLength(
      1,
    );
    expect(triggered.state.find((r) => r.status === "active")?.id).toBe("a");
  });

  it("GC：confidence(importance) < 0.55 且 idle >= 30 天的 active 归档，边界不命中", async () => {
    const atBoundary = makeRow({
      id: "gc-hit",
      importance: 0.5,
      lastAccessedAt: new Date(NOW.getTime() - 30 * 86_400_000),
    });
    const fresh = makeRow({
      id: "fresh",
      importance: 0.5,
      lastAccessedAt: new Date(NOW.getTime() - 29 * 86_400_000),
    });
    const trusted = makeRow({
      id: "trusted",
      importance: 0.55,
      lastAccessedAt: OLD,
    });
    const { service, state } = makeService([atBoundary, fresh, trusted]);
    const result = await service.consolidate({ now: NOW });
    expect(result.counts.archivedGc).toBe(1);
    expect(state.find((r) => r.id === "gc-hit")?.status).toBe("archived");
    expect(state.find((r) => r.id === "fresh")?.status).toBe("active");
    expect(state.find((r) => r.id === "trusted")?.status).toBe("active");
  });

  it("getStatus 返回生效配置 + 上次结果；真跑落审计，dryRun 不落", async () => {
    const { service, auditLog } = makeService([
      makeRow({ id: "x", vitality: 0.1, lastAccessedAt: NOW }),
    ]);
    expect(service.getStatus().lastResult).toBeNull();
    expect(service.getStatus().config.decayFactor).toBe(0.92);

    const dry = await service.consolidate({ dryRun: true, now: NOW });
    expect(service.getStatus().lastResult).toEqual(dry);
    expect(auditLog).not.toHaveBeenCalled();

    const real = await service.consolidate({ now: NOW });
    expect(service.getStatus().lastResult).toEqual(real);
    expect(auditLog).toHaveBeenCalledTimes(1);
    const auditArgs = (auditLog.mock.calls[0] ?? []) as unknown[];
    expect(auditArgs[0]).toMatchObject({
      action: "memory_governance.memory_consolidate",
      resource: "memory",
    });
  });

  it("controller：run 透传 dryRun，status 读 service", async () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, MemoryConsolidateController),
    ).toBe("memory-governance/consolidate");
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        MemoryConsolidateController.prototype.run,
      ),
    ).toBe("run");
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        MemoryConsolidateController.prototype.getStatus,
      ),
    ).toBe("status");

    const service = {
      consolidate: jest.fn(async () => ({ dryRun: true })),
      getStatus: jest.fn(() => ({ config: {}, lastResult: null })),
    };
    const controller = new MemoryConsolidateController(service as never);
    await controller.run({ dryRun: true });
    expect(service.consolidate).toHaveBeenCalledWith({ dryRun: true });
    controller.getStatus();
    expect(service.getStatus).toHaveBeenCalledTimes(1);
  });
});
