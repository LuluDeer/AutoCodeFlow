/**
 * R302 · AuditService.listAgentSessionGrantRevocations —— 会话内撤销历史读面
 * 服务级判据钉子（单测级）。
 *
 * 钉住 brief §三：
 *  ① 谓词全部参数化下发：`action` / `resource` 等值 + `detail->>'sessionId'`
 *     走 TypeORM `Raw` 算子（`sessionId` 绑定参数，不拼进 SQL 字面量），禁止
 *     全表 find 后内存过滤；
 *  ② 排序 `createdAt DESC, id DESC`（同毫秒碰撞补 id 决胜键）；
 *  ③ `limit` 钳制 1..50：0 → 1、1 → 1、50 → 50、51 → 50、NaN → 20，
 *     缺省 → 20；非法/越界安全回落，不抛 400；
 *  ④ 空结果原样返回 `[]`。
 *
 * 实现形态：`repo.find({ where, order, take })` 纯对象传参（不用链式
 * QueryBuilder——见 service 方法头注「防回归」段：守卫会把链文本里的
 * `x.y` 列名字面量误判成 action 码）。本 spec 捕获 `find` 的 options 对象断言。
 */
import { DataSource, FindOperator, Repository } from "typeorm";
import { AuditService } from "../audit.service";
import { AuditLog } from "../entities/audit-log.entity";
import {
  AGENT_SESSION_GRANT_AUDIT_RESOURCE,
  AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION,
} from "../../../common/constants/agent-audit-actions";

interface RevocationFindOptions {
  where: {
    action: string;
    resource: string;
    detail: FindOperator<Record<string, unknown>>;
  };
  order: { createdAt: "DESC"; id: "DESC" };
  take: number;
}

function makeRepo(rows: AuditLog[]) {
  const find = jest.fn(async () => rows);
  const repo = { find } as unknown as Repository<AuditLog>;
  return { repo, find };
}

function makeService(rows: AuditLog[]) {
  const { repo, find } = makeRepo(rows);
  // 第三参 leaderGate 可选（null = 门禁不生效，与既有单测装配先例一致）。
  const service = new AuditService(repo, {} as DataSource, null);
  return { service, find };
}

const row = (overrides: Partial<AuditLog> = {}): AuditLog =>
  ({
    id: 1,
    userId: 7,
    username: "alice",
    action: AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION,
    resource: AGENT_SESSION_GRANT_AUDIT_RESOURCE,
    resourceId: "aprs-sess-abc123",
    detail: {
      sessionId: "sess-001",
      toolName: "run_shell",
      approvalKey: "aprs-sess-abc123",
      originalDecidedBy: "bob",
      revokedBy: "alice",
      revokedAt: "2026-12-10T03:00:00.000Z",
    },
    ip: "10.0.0.1",
    result: "success",
    createdAt: new Date("2026-12-10T03:00:00.000Z"),
    ...overrides,
  }) as AuditLog;

/** 取 `repo.find` 第一次调用的 options（单条路径只调一次 find）。 */
function captureFindOptions(find: jest.Mock): RevocationFindOptions {
  expect(find).toHaveBeenCalledTimes(1);
  return find.mock.calls[0][0] as RevocationFindOptions;
}

describe("AuditService · listAgentSessionGrantRevocations（R302）", () => {
  it("① 谓词参数化：action/resource 等值，detail 走 Raw 算子且绑定 sessionId", async () => {
    const { service, find } = makeService([row()]);

    const rows = await service.listAgentSessionGrantRevocations("sess-001");

    expect(rows).toHaveLength(1);
    const opts = captureFindOptions(find);

    expect(opts.where.action).toBe(AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION);
    expect(opts.where.resource).toBe(AGENT_SESSION_GRANT_AUDIT_RESOURCE);

    // detail 条件必须是 TypeORM FindOperator（type=raw），且 sessionId 走
    // 绑定参数（objectLiteralParameters），不允许内拼进 SQL 字面量。
    const detailOp = opts.where.detail;
    expect(detailOp).toBeInstanceOf(FindOperator);
    expect(detailOp.type).toBe("raw");
    expect(detailOp.objectLiteralParameters).toEqual({
      sessionId: "sess-001",
    });
    // Raw 的 SQL 生成器仍按 jsonb 提取路径 `->> 'sessionId'` 取值（与 219
    // 部分表达式索引 `((detail->>'sessionId'))` 逐字对齐）。
    const sql = detailOp.getSql?.("AuditLog.detail");
    expect(sql).toContain("->> 'sessionId'");
  });

  it("② 排序 createdAt DESC, id DESC（同毫秒碰撞补 id 决胜键）", async () => {
    const { service, find } = makeService([row()]);

    await service.listAgentSessionGrantRevocations("sess-001");

    const opts = captureFindOptions(find);
    expect(opts.order).toEqual({ createdAt: "DESC", id: "DESC" });
  });

  it.each([
    // 入参 limit → 钳制后的 take
    [0, 1],
    [1, 1],
    [50, 50],
    [51, 50],
    [NaN, 20],
    [undefined, 20],
  ])(
    "③ limit=%p → take=%p（越界/非法安全回落，不抛 400）",
    async (input, expected) => {
      const { service, find } = makeService([row()]);

      await service.listAgentSessionGrantRevocations("sess-001", input);

      const opts = captureFindOptions(find);
      expect(opts.take).toBe(expected);
    },
  );

  it("④ 空结果原样返回 []（不伪装、不抛错）", async () => {
    const { service } = makeService([]);

    const rows = await service.listAgentSessionGrantRevocations("sess-001");

    expect(rows).toEqual([]);
  });
});
