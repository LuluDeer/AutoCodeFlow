/**
 * R68-C2（Wave 32）员工会话列表的「在等我」读面。
 *
 * ## 为什么值得一条 spec
 *
 * 员工的会话列表与详情走两条不同的路：列表是`listMineForEmployee` 的裸 SQL 投影，
 * 详情是 `AgentSession` 实体整行。C2 之前列表行**连 `waitingFor` 都没有** ⇒ 员工在
 * 一屏会话里看不出「哪条在等我」「哪条是系统 60 秒后自己会走」。
 *
 * 本测试钉住三件事：
 *   ① SQL 多取一列 `s."waitingFor"`（列名带引号驼峰，与实体一致）；
 *   ② `needsMe` 在服务端派生，判据与 `waitingForApproval` 同源（不在本服务重写字面量）；
 *   ③ `auto_resume`（系统自己会走）**不得**被标成 needsMe —— 这正是 C2 要消灭的误解。
 *
 * ## 验证级别
 *
 * 单测 / 假 DataSource（第 2 级）。真 PG 的列存在性与类型见迁移，不在本文件。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { EmployeeThreadService } from "../employee-thread.service";
import {
  WAITING_FOR_AUTO_RESUME,
  waitingForApproval,
} from "../../agent/runtime/agent-approval-waiting";
import { EmployeeDeskSessionItemDto } from "../dto/employee-desk.dto";

function makeService(rows: Array<Record<string, unknown>>) {
  const dataSource = {
    query: jest.fn(async (sql: string) =>
      sql.includes("COUNT(*)") ? [{ total: rows.length }] : rows,
    ),
  };
  const service = new EmployeeThreadService(
    {} as never,
    {} as never,
    {} as never,
    dataSource as never,
  );
  return { service, dataSource };
}

const baseRow = {
  sessionId: "s-1",
  threadId: "t-1",
  title: "订单对账",
  titleSource: "auto",
  status: "waiting_input",
  createdAt: new Date("2026-12-26T03:00:00.000Z"),
  lastActiveAt: new Date("2026-12-26T03:00:00.000Z"),
};

describe("R68-C2：员工会话列表行的等待读面", () => {
  it('SQL 多取 s."waitingFor" 一列（其余谓词/排序不变）', async () => {
    const { service, dataSource } = makeService([]);
    await service.listMineForEmployee("emp-1", 2, {});

    const listSql = (dataSource.query as jest.Mock).mock.calls[0][0] as string;
    expect(listSql).toContain('s."waitingFor" AS "waitingFor"');
    // 既有列不许被顺手删掉（这条投影是 7 列补到 9 列，不是重写）
    for (const column of ["title", "titleSource", "status", "createdAt"]) {
      expect(listSql).toContain(`s."${column}" AS "${column}"`);
    }
    // 计数 SQL 不加 join 列之外的东西（仍不含 waitingFor）
    const countSql = (dataSource.query as jest.Mock).mock.calls[1][0] as string;
    expect(countSql).not.toContain("waitingFor");
  });

  it("审批等待 ⇒ needsMe=true，且 waitingFor 原文原样下发", async () => {
    const waitingFor = waitingForApproval("apr-x");
    const { service } = makeService([{ ...baseRow, waitingFor }]);

    const out = await service.listMineForEmployee("emp-1", 2, {});

    expect(out.data[0].waitingFor).toBe(waitingFor);
    expect(out.data[0].needsMe).toBe(true);
  });

  it("auto_resume ⇒ needsMe=false（系统自己会走，绝不能被标成「在等我」）", async () => {
    const { service } = makeService([
      { ...baseRow, waitingFor: WAITING_FOR_AUTO_RESUME },
    ]);

    const out = await service.listMineForEmployee("emp-1", 2, {});

    expect(out.data[0].waitingFor).toBe(WAITING_FOR_AUTO_RESUME);
    expect(out.data[0].needsMe).toBe(false);
  });

  it("未知/空/缺列 ⇒ needsMe=false 且 waitingFor 保持 null（不编造）", async () => {
    const { service } = makeService([
      { ...baseRow, sessionId: "s-1", waitingFor: null },
      { ...baseRow, sessionId: "s-2", waitingFor: "等待执行器 asg-1 澄清回复" },
      { ...baseRow, sessionId: "s-3" }, // 旧响应形状：列缺席
    ]);

    const out = await service.listMineForEmployee("emp-1", 2, {});

    expect(out.data.map((row) => row.needsMe)).toEqual([false, false, false]);
    expect(out.data[0].waitingFor).toBeNull();
    expect(out.data[1].waitingFor).toBe("等待执行器 asg-1 澄清回复");
    // 缺席 ⇒ undefined（不硬塞 null，也不塞 'other' 之类占位）
    expect(out.data[2].waitingFor).toBeUndefined();
  });

  it("列表行的其余列逐字不变（补口不得改既有形状）", async () => {
    const { service } = makeService([{ ...baseRow, waitingFor: null }]);

    const out = await service.listMineForEmployee("emp-1", 2, {
      page: 1,
      pageSize: 20,
    });

    expect(out.data[0]).toMatchObject({
      sessionId: "s-1",
      threadId: "t-1",
      title: "订单对账",
      titleSource: "auto",
      status: "waiting_input",
    });
    expect(out.total).toBe(1);
    expect(out.page).toBe(1);
    expect(out.pageSize).toBe(20);
  });

  it("DTO 声明了 waitingFor/needsMe，且 needsMe 是必填（不是可选布尔）", () => {
    // ES2021 + useDefineForClassFields=false ⇒ 无初始化器的字段不是自有属性，
    // 所以按源码文本而非 `new` 出来的键断言（同 agent 侧契约 spec 的口径）。
    const source = readFileSync(
      join(__dirname, "../dto/employee-desk.dto.ts"),
      "utf8",
    );
    expect(source).toMatch(/\bwaitingFor: string \| null;/);
    expect(source).toMatch(/\bneedsMe: boolean;/);
    expect(source).not.toMatch(/\bneedsMe\?:/);
    // 类型存在性（防止 DTO 被改名）
    expect(typeof EmployeeDeskSessionItemDto).toBe("function");
  });
});
