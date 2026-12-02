/**
 * R3（api-runtime-round2）· 判据纯函数化后的**逐字等价**钉子。
 *
 * `explainConsumeFailureFromRow()`（纯函数）与 `AgentApprovalsService.explainConsumeFailure()`
 * （「查行 → 调纯函数」的薄壳）必须对同一夹具给出**同一个字符串**：
 *   · 8 组表驱动覆盖 `missing` / `not_granted`（pending/denied/consumed/指纹一致
 *     的 granted）/ `policy_changed`（指纹不一致、行指纹缺失、当前指纹缺失）；
 *   · 同时钉住优先级：非 granted 的行即使指纹不一致也必须先报 `not_granted`。
 *
 * 该表是「重构不改语义」的机械证据：任何一侧的判据/顺序漂移都会红。
 */
import type { AgentApprovalStatus } from "../entities/agent-approval.entity";
import {
  AgentApprovalsService,
  explainConsumeFailureFromRow,
} from "../runtime/agent-approvals.service";

type Failure = "policy_changed" | "not_granted" | "missing";

const FP = "a".repeat(64);

interface Case {
  name: string;
  row: {
    status: AgentApprovalStatus;
    policyFingerprint: string | null;
  } | null;
  current: string | null;
  expected: Failure;
}

const CASES: Case[] = [
  {
    name: "missing：行不存在 ⇒ missing",
    row: null,
    current: FP,
    expected: "missing",
  },
  {
    name: "priority：pending 行（即使指纹不一致）⇒ not_granted",
    row: { status: "pending", policyFingerprint: "stale" },
    current: FP,
    expected: "not_granted",
  },
  {
    name: "denied ⇒ not_granted",
    row: { status: "denied", policyFingerprint: FP },
    current: FP,
    expected: "not_granted",
  },
  {
    name: "consumed ⇒ not_granted",
    row: { status: "consumed", policyFingerprint: FP },
    current: FP,
    expected: "not_granted",
  },
  {
    name: "granted + 指纹一致 ⇒ not_granted（并发输家/已被用掉）",
    row: { status: "granted", policyFingerprint: FP },
    current: FP,
    expected: "not_granted",
  },
  {
    name: "granted + 指纹不一致 ⇒ policy_changed",
    row: { status: "granted", policyFingerprint: "stale" },
    current: FP,
    expected: "policy_changed",
  },
  {
    name: "granted + 行指纹缺失（旧单）⇒ policy_changed",
    row: { status: "granted", policyFingerprint: null },
    current: FP,
    expected: "policy_changed",
  },
  {
    name: "granted + 当前指纹缺失 ⇒ policy_changed（fail-closed）",
    row: { status: "granted", policyFingerprint: FP },
    current: null,
    expected: "policy_changed",
  },
];

describe("R3 · explainConsumeFailureFromRow 与服务方法逐字等价（8 组表驱动）", () => {
  it.each(CASES)("$name", async ({ row, current, expected }) => {
    // 纯函数侧：直接喂行（null = 行不存在）。
    const pure = explainConsumeFailureFromRow(row, current);

    // 服务方法侧：同一夹具经「查行薄壳」。
    const repo = {
      findOne: jest.fn(async () => (row ? { ...row } : null)),
    };
    const svc = new AgentApprovalsService(repo as never);
    const shell = await svc.explainConsumeFailure(
      "apr-s-1-equivalence",
      current,
    );

    expect(shell).toBe(expected);
    expect(pure).toBe(expected);
    // 逐字等价：两侧必须是同一个字符串（不是"都 truthy"）。
    expect(shell).toBe(pure);
    // 薄壳仍只查一次行（外部调用方的既有语义/往返不变）。
    expect(repo.findOne).toHaveBeenCalledTimes(1);
  });
});
