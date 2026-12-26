import {
  withStaleResultCleared,
  CLEAR_STALE_RESULT_SQL,
} from "../stale-result.util";
import { RESUME_NODE_SQL } from "../intervention-branch.util";
import { RESUME_ESCALATED_NODE_SQL } from "../intervention-escalation.util";
import {
  RESUME_BLOCKED_GATE_NODE_SQL,
  RESUME_ESCALATED_GATE_NODE_SQL,
} from "../gate-intervention.util";
import {
  UPDATE_RETRY_SQL,
  UPDATE_REASSIGN_SQL,
} from "../intervention-sql.util";

/**
 * R75 / W38 · 恢复节点时必须清掉上一次没跑成留下的两个命名空间。
 *
 * 这些 SQL 是常量字符串，判据只能逐字钉：**任何一个写点漏了都没有报错**，
 * 只会让「已恢复的节点」继续带着旧的卡住原因。
 */
describe("stale-result · 恢复时清 dispatch.budget / promoter", () => {
  it("片段只删两个命名空间，且对非对象 result 不动", () => {
    expect(CLEAR_STALE_RESULT_SQL).toContain(`"result" - 'promoter'`);
    expect(CLEAR_STALE_RESULT_SQL).toContain(`#- '{dispatch,budget}'`);
    // 非对象原样保留：result 也是节点产出，标量/数组历史形状不能被抹成 {}
    expect(CLEAR_STALE_RESULT_SQL).toContain(
      `jsonb_typeof("result") = 'object'`,
    );
    expect(CLEAR_STALE_RESULT_SQL).toContain('ELSE "result"');
  });

  it("withStaleResultCleared 追加到 SET 子句之后（不破坏原有赋值）", () => {
    const out = withStaleResultCleared(`"state" = 'queued', "sla_at" = NULL`);
    expect(out.startsWith(`"state" = 'queued', "sla_at" = NULL,\n`)).toBe(true);
    expect(out).toContain(`"result" = CASE`);
  });

  it.each([
    ["RESUME_NODE_SQL", RESUME_NODE_SQL],
    ["RESUME_ESCALATED_NODE_SQL", RESUME_ESCALATED_NODE_SQL],
    ["RESUME_BLOCKED_GATE_NODE_SQL", RESUME_BLOCKED_GATE_NODE_SQL],
    ["RESUME_ESCALATED_GATE_NODE_SQL", RESUME_ESCALATED_GATE_NODE_SQL],
    ["UPDATE_RETRY_SQL", UPDATE_RETRY_SQL],
    ["UPDATE_REASSIGN_SQL", UPDATE_REASSIGN_SQL],
  ])("%s 带清理片段且仍保留原条件写谓词", (_name, sql) => {
    expect(sql).toContain(`- 'promoter'`);
    expect(sql).toContain(`#- '{dispatch,budget}'`);
    // 条件写纪律不破：仍在 WHERE 里有状态谓词
    expect(sql).toMatch(/WHERE\s+"id" = \$1::uuid/);
  });
});
