import { DataSource } from "typeorm";
import { AgentApproval } from "../../entities/agent-approval.entity";
import {
  AgentApprovalsService,
  EXPIRE_STALE_PENDING_SCAN_CAP,
} from "../agent-approvals.service";

/**
 * R9-FIX（P2）· `expireStalePending`：**绑定参数上限 + 扫描上限**的双重回归锁。
 *
 * ## 缺陷
 *
 * 上一轮把 `expireStalePending` 从「逐行 update」改成一条 `UPDATE … WHERE id IN
 * (:...ids)`，但留了两个洞：
 *   ① `IN (:...ids)` 把 W 张陈旧单展开成 **W 个绑定参数**。PG 扩展协议的绑定参数
 *      上限是 65535（Int16 计数），越界即整条语句被拒 ⇒ **陈旧单永不过期**，会话
 *      永久 `waiting_input`（正是 PK-19 要消灭的死状态）。而且越界后**重放仍越界**
 *      ——宽度由事故规模决定，不随重试变小。
 *   ② 前置 `find` **没有 `take`**：陈旧单越多，单拍扫描与单条 UPDATE 的宽度都由
 *      事故规模决定，cron 拍可能被拖成分钟级。
 *
 * ## 修法
 *
 *   ① `IN (:...ids)` → `= ANY(:ids::uuid[])`：整批 id 是**一个**数组参数，参数
 *      个数恒为 5（status/decidedBy/decidedAt + ids 数组 + pending 谓词），与 W 无关；
 *   ② `find` 补 `take: EXPIRE_STALE_PENDING_SCAN_CAP`（1000，与 `sweepStaleRunning`
 *      同款纪律）+ `order: { createdAt: "ASC" }`（最老的先处理，不会饿死）。
 *
 * 反证：把 ① 改回 `IN (:...ids)` ⇒ 下面的参数个数断言红（占位符变 300 个）；
 * 把 ② 去掉 `take` ⇒ `take` 断言红。
 */

async function offlineDataSource(): Promise<DataSource> {
  const ds = new DataSource({
    type: "postgres",
    host: "127.0.0.1",
    port: 5432,
    username: "offline",
    password: "offline",
    database: "offline",
    entities: [AgentApproval],
    synchronize: false,
    logging: false,
  });
  await (ds as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
  return ds;
}

const UUID = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** SQL 里 `$n` 占位符的最大序号（= 绑定参数个数）。 */
function maxPlaceholder(sql: string): number {
  const matches = [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
  return matches.length === 0 ? 0 : Math.max(...matches);
}

/** 构造一个只暴露本方法所需面的仓储替身（链式方法转发给真实 QB）。 */
function makeService(ds: DataSource, staleCount: number) {
  const captured: Array<{ sql: string; params: unknown[] }> = [];
  const findCalls: Array<Record<string, unknown>> = [];
  const staleRows = Array.from({ length: staleCount }, (_, i) => ({
    id: UUID(i + 1),
    sessionId: `s-${i + 1}`,
  }));
  const repo = {
    find: jest.fn(async (opts: Record<string, unknown>) => {
      findCalls.push(opts);
      return staleRows;
    }),
    createQueryBuilder: jest.fn(() => {
      let real: any = ds.createQueryBuilder();
      const chain = ["update", "set", "where", "andWhere", "returning"];
      const proxy: Record<string, unknown> = {};
      for (const m of chain) {
        proxy[m] = (...args: unknown[]) => {
          const next = real[m](...args);
          if (next && typeof next === "object") real = next;
          return proxy;
        };
      }
      proxy.execute = async () => {
        const [sql, params] = real.getQueryAndParameters();
        captured.push({ sql, params: params as unknown[] });
        return { affected: staleRows.length, raw: [] };
      };
      return proxy;
    }),
  };
  const svc = new AgentApprovalsService(repo as never);
  return { svc, captured, findCalls, staleRows };
}

describe("R9-FIX · expireStalePending 的参数个数与扫描上限", () => {
  it("W=3 ⇒ 5 个参数，ids 是单个数组（不是 3 个标量）", async () => {
    const ds = await offlineDataSource();
    const { svc, captured } = makeService(ds, 3);
    await svc.expireStalePending(new Date("2026-01-01T00:00:00.000Z"));

    expect(captured).toHaveLength(1);
    const { sql, params } = captured[0];
    expect(params).toHaveLength(5);
    // 参数顺序：status / decidedBy / decidedAt（set 顺序）+ ids 数组 + pending 谓词。
    const idParam = params.find((p) => Array.isArray(p)) as string[];
    expect(idParam).toEqual([UUID(1), UUID(2), UUID(3)]);
    expect(maxPlaceholder(sql)).toBe(5);
    expect(sql).toContain('"id" = ANY($');
    expect(sql).toContain("::uuid[])");
    // 旧实现 `IN (:...ids)` 的指纹：绝不能出现 `"id" IN (`
    expect(sql).not.toMatch(/"id"\s+IN\s*\(/);
  });

  it("W=300 ⇒ **仍然** 5 个参数（旧实现是 303 个）", async () => {
    const ds = await offlineDataSource();
    const { svc, captured } = makeService(ds, 300);
    await svc.expireStalePending(new Date("2026-01-01T00:00:00.000Z"));
    expect(captured[0].params).toHaveLength(5);
    expect(maxPlaceholder(captured[0].sql)).toBe(5);
    const idParam = captured[0].params.find((p) =>
      Array.isArray(p),
    ) as string[];
    expect(idParam).toHaveLength(300);
  });

  it("前置 find 带 take 上限与最老优先的排序（缺陷 ② 的回归锁）", async () => {
    const ds = await offlineDataSource();
    const { svc, findCalls } = makeService(ds, 1);
    await svc.expireStalePending(new Date("2026-01-01T00:00:00.000Z"));

    expect(findCalls).toHaveLength(1);
    const opts = findCalls[0] as {
      take?: number;
      order?: Record<string, string>;
    };
    // 没有 take 的扫描 = 宽度由事故规模决定（本次修的就是这个）。
    expect(opts.take).toBe(EXPIRE_STALE_PENDING_SCAN_CAP);
    expect(opts.take).toBe(1000);
    // 最老优先：createdAt 单调 ⇒ 先扫到最老的，剩下的下一拍继续，不会饿死。
    expect(opts.order).toEqual({ createdAt: "ASC" });
  });
});
