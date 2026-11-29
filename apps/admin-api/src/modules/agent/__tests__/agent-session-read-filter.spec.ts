import { AgentController } from "../agent.controller";
import { AgentSessionService } from "../runtime/agent-session.service";
import { UserRole } from "../../users/entities/user.entity";

/**
 * Round16 红队缺陷修复：GET /agent/sessions 读面归属收口。
 * CodeGraph 确认 AgentSession 实体没有 executorId 列；唯一真实归属列是
 * createdBy（`user:<username>` / `system:<...>`），contextJson/scopeJson 是
 * 调用方可写的描述性 JSON，不能当归属凭据。故按 createdBy 收口。
 */
const mkUser = (id: number, username: string, role: UserRole) => ({
  id,
  username,
  email: `${username}@local`,
  role,
  isActive: true,
});
const ADMIN = mkUser(1, "root", UserRole.ADMIN);
const ALICE = mkUser(2, "alice", UserRole.USER);
const BOB = mkUser(3, "bob", UserRole.USER);
const SESSIONS = [
  { id: "s-alice", createdBy: "user:alice", contextJson: { secret: "a" } },
  { id: "s-bob", createdBy: "user:bob", contextJson: { secret: "b" } },
  { id: "s-cron", createdBy: "system:cron", contextJson: { secret: "c" } },
  { id: "s-legacy", createdBy: null, contextJson: { secret: "d" } },
];

function build() {
  const conditions: Array<{ cond: string; params?: Record<string, unknown> }> =
    [];
  const qb: Record<string, unknown> = {};
  const chain = () => qb;
  Object.assign(qb, {
    andWhere(cond: string, params?: Record<string, unknown>) {
      conditions.push({ cond, params });
      return qb;
    },
    orderBy: chain,
    skip: chain,
    take: chain,
    getManyAndCount: async () => {
      let rows = SESSIONS;
      for (const c of conditions) {
        if (/1 = 0/.test(c.cond)) rows = [];
        if (/s\.createdBy = :__viewer/.test(c.cond))
          rows = rows.filter((r) => r.createdBy === c.params?.__viewer);
      }
      return [rows, rows.length];
    },
  });
  const svc = Object.create(
    AgentSessionService.prototype,
  ) as AgentSessionService;
  Object.assign(svc as unknown as Record<string, unknown>, {
    sessions: { createQueryBuilder: jest.fn(() => qb) },
  });
  return { svc, conditions };
}

const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

describe("Round16 agent 会话读面按 createdBy 过滤", () => {
  it("① ADMIN 全量：不加归属谓词，system/存量行照旧可见", async () => {
    const { svc, conditions } = build();
    const out = await svc.list({ viewer: ADMIN });
    expect(ids(out.items)).toEqual(["s-alice", "s-bob", "s-cron", "s-legacy"]);
    expect(conditions.some((c) => c.cond.includes("createdBy"))).toBe(false);
  });

  it("② 内部调用省略 viewer：旧行为全量、零谓词", async () => {
    const { svc, conditions } = build();
    expect(ids((await svc.list({})).items)).toHaveLength(4);
    expect(ids((await svc.list({ viewer: null })).items)).toHaveLength(4);
    expect(conditions).toEqual([]);
  });

  it("③ 普通用户只看自己发起的会话，跨用户 context/scope 不可见", async () => {
    const { svc, conditions } = build();
    const out = await svc.list({ viewer: ALICE });
    expect(ids(out.items)).toEqual(["s-alice"]);
    expect(out.total).toBe(1);
    expect(conditions).toContainEqual({
      cond: "s.createdBy = :__viewer",
      params: { __viewer: "user:alice" },
    });
  });

  it("④ 换一个普通用户：看到的是自己的会话，前一个用户的不可见", async () => {
    const { svc } = build();
    expect(ids((await svc.list({ viewer: BOB })).items)).toEqual(["s-bob"]);
  });

  it("⑤ 无 username 的主体（API-Key 等）fail-closed 空集", async () => {
    const { svc, conditions } = build();
    const out = await svc.list({
      viewer: { role: UserRole.USER, username: undefined },
    });
    expect(out.items).toEqual([]);
    expect(out.total).toBe(0);
    expect(conditions.some((c) => c.cond === "1 = 0")).toBe(true);
  });

  it("⑥ controller 把 @CurrentUser 身份透传给 service.list", async () => {
    const sessions = { list: jest.fn(async () => ({ items: [], total: 0 })) };
    const ctl = new AgentController(
      sessions as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await ctl.list(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      ALICE,
    );
    expect(sessions.list).toHaveBeenCalledWith(
      expect.objectContaining({ viewer: ALICE }),
    );
  });
});
