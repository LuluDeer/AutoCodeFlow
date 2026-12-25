/**
 * C3（Wave 32）· 上下文折叠账本只读端点：归属 + 白名单投影 + 有界读侧。
 *
 * 缺口：`agent_sessions.contextFoldStreak` / `contextFoldLedger` 在 HTTP 面**零出口**
 * （详情 DTO 没有这两列、openapi 没有、两个客户端 grep `contextFold` = 0），而它是
 * 「它怎么忘了前面说的」与「`context_not_converging` 失败为什么终止」的唯一成因载体
 * ——会话收敛时只剩一句中文 `errorMessage`。
 *
 * 本 spec 钉住五件事：
 *  ① 方法级 `@Roles(ADMIN, USER)` 覆盖类级 ADMIN（员工侧本人会话可读），路由挂在
 *     `sessions/:id/context-folds` 下（归属校验与 `detail` 同口径）；
 *  ② USER 本人 200、他人 404 **同形**（与不存在逐字一致，不泄露存在性），越权时
 *     **零投影**（不因为报错路径去算账本）；
 *  ③ 三态投影：`null` ⇒ `absent`、`[]` ⇒ `empty`、有行 ⇒ `present`——缺省**不得**
 *     被渲染成「未压缩」（本仓主导缺陷类）；
 *  ④ 白名单与有界：条目键集逐字固定；坏值/缺 `turnSeq` 的行被丢弃并计数；120 行
 *     只回最近 N 条且 `truncated=true`；`limit` 非法/越界安全回落（不 400）；
 *  ⑤ 成因归因只认**行首前缀**白名单（`context_not_converging` /
 *     `context_unrecoverable`），正文中间出现同一串字**不算**；并反向断言写入口
 *     里确实存在这两个字面量（防投影侧与写入口各写一份常量后漂移）。
 *
 * 断言层级：**单测 / 内存替身**——只证明权限判定与投影这一分支成立，不证明真实 PG
 * 上的账本行数/streak 与桌面渲染（那需要第 3 / 4 级验证）。
 */
import { PATH_METADATA, METHOD_METADATA } from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AppError } from "../../../common/errors/app-error";
import { UserRole } from "../../users/entities/user.entity";
import { AgentController } from "../agent.controller";
import { AgentApprovalsService } from "../runtime/agent-approvals.service";
import { CONTEXT_FOLD_STREAK_LIMIT } from "../runtime/agent-runtime.service";
import {
  CONTEXT_FOLD_DEFAULT_LIMIT,
  CONTEXT_FOLD_MAX_LIMIT,
  CONTEXT_FOLD_TOOL_CALL_IDS_MAX,
  projectContextFolds,
  projectContextFoldEntry,
} from "../dto/agent-context-fold.dto";

const SID = "11111111-1111-4111-8111-111111111111";

const OWNER = {
  id: 11,
  username: "u1",
  email: "u1@example.test",
  role: UserRole.USER,
  isActive: true,
} as AuthUser;
const OTHER = { ...OWNER, id: 22, username: "u2" } as AuthUser;
const ADMIN = {
  ...OWNER,
  id: 1,
  username: "admin",
  role: UserRole.ADMIN,
} as AuthUser;

/** 一行「什么都有」的账本行：用来证明投影确实在逐列挑选，而不是原样透传。 */
function ledgerRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    turnSeq: 7,
    tokensBefore: 26_500,
    tokensAfter: 21_400,
    foldedMessages: 6,
    foldedToolCallIds: ["call-a", "call-b"],
    digestHash: "d".repeat(64),
    maxTokens: 24_000,
    streakAfter: 1,
    // 下面这些**不在**白名单里（写入侧可能有、投影必须不出网）。
    rawFoldedBody: "被折掉的原始正文",
    secret: "sk-live-should-not-leak",
    ...overrides,
  };
}

/** 白名单键集（顺序无关；排序后逐字比较）。新增/删除字段必须先改这里。 */
const ENTRY_KEYS = [
  "digestHash",
  "foldedMessages",
  "foldedToolCallIds",
  "maxTokens",
  "streakAfter",
  "tokensAfter",
  "tokensBefore",
  "turnSeq",
];

const RESPONSE_KEYS = [
  "attribution",
  "converged",
  "dropped",
  "entries",
  "limit",
  "state",
  "streak",
  "streakLimit",
  "total",
  "truncated",
];

function harness(
  options: { createdBy?: string; missing?: boolean; session?: unknown } = {},
) {
  const { createdBy = "user:11", missing = false } = options;
  const row = options.session ?? {
    id: SID,
    status: "running",
    createdBy,
    contextFoldStreak: 1,
    contextFoldLedger: [ledgerRow()],
    errorMessage: null,
  };
  const sessions = {
    requireById: jest.fn(async (id: string) => {
      if (missing)
        throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId: id });
      return row;
    }),
  };
  const ctl = new AgentController(
    sessions as never,
    { resolveBudget: jest.fn() } as never,
    { listForSession: jest.fn() } as never as AgentApprovalsService,
    { add: jest.fn() } as never,
    { get: () => false } as never,
  );
  return { ctl, sessions };
}

describe("C3 · 端点放行面与路由（元数据级）", () => {
  const proto = AgentController.prototype as unknown as Record<string, unknown>;
  const rolesOf = (method: string): unknown =>
    Reflect.getMetadata(ROLES_KEY, proto[method] as object);

  it("类级仍是 ADMIN-only，本方法显式放行 USER（员工侧本人会话要能读）", () => {
    expect(Reflect.getMetadata(ROLES_KEY, AgentController)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(rolesOf("contextFolds")).toEqual([UserRole.ADMIN, UserRole.USER]);
  });

  it("路由挂在 sessions/:id/context-folds 上，方法是 GET", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, proto.contextFolds as object),
    ).toBe("sessions/:id/context-folds");
    expect(
      Reflect.getMetadata(METHOD_METADATA, proto.contextFolds as object),
    ).toBe(RequestMethod.GET);
  });
});

describe("C3 · 归属判定（本人 200 / 他人与不存在 404 同形）", () => {
  it("USER 本人会话 200，且投影里带上账本行", async () => {
    const { ctl } = harness({ createdBy: "user:11" });
    const out = await ctl.contextFolds(SID, undefined, OWNER);
    expect(out.state).toBe("present");
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0].turnSeq).toBe(7);
  });

  it("USER 本人会话（createdBy 走历史裸 id 形态）同样 200", async () => {
    const { ctl } = harness({ createdBy: "11" });
    const out = await ctl.contextFolds(SID, undefined, OWNER);
    expect(out.state).toBe("present");
  });

  it("USER 他人会话 404，且与不存在同形（同码/同状态/同文案）", async () => {
    const denied = harness({ createdBy: "user:11" });
    const missing = harness({ missing: true });

    const deniedErr = await denied.ctl
      .contextFolds(SID, undefined, OTHER)
      .then(() => null)
      .catch((err: unknown) => err as AppError);
    const missingErr = await missing.ctl
      .contextFolds(SID, undefined, OTHER)
      .then(() => null)
      .catch((err: unknown) => err as AppError);

    expect(deniedErr).not.toBeNull();
    expect(missingErr).not.toBeNull();
    // 同形 = 人看不出「这个会话不存在」与「它存在但不是你的」的区别。
    expect(deniedErr?.errorCode).toBe("AGENT_SESSION_NOT_FOUND");
    expect(missingErr?.errorCode).toBe("AGENT_SESSION_NOT_FOUND");
    expect(deniedErr?.getStatus()).toBe(missingErr?.getStatus());
    expect(deniedErr?.message).toBe(missingErr?.message);
    // 不泄露存在性：文案里不出现任何主体信息。
    expect(deniedErr?.message).not.toContain(OTHER.username);
  });

  it("越权时**零账本投影**：拒绝发生在投影之前，不会为了报错去算别人的账本", async () => {
    const { ctl, sessions } = harness({ createdBy: "user:11" });
    await expect(ctl.contextFolds(SID, "5", OTHER)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    // 归属校验只读一次会话行（与 detail 同口径），不额外读账本/步骤/工具调用。
    expect(sessions.requireById).toHaveBeenCalledTimes(1);
  });

  it("ADMIN 可读他人会话（行为不变）", async () => {
    const { ctl } = harness({ createdBy: "user:22" });
    const out = await ctl.contextFolds(SID, undefined, ADMIN);
    expect(out.state).toBe("present");
  });
});

describe("C3 · 三态投影（absent / empty / present 必须可分辨）", () => {
  it("列是 null ⇒ absent，entries 空，truncated=false", () => {
    const out = projectContextFolds({
      contextFoldLedger: null,
      contextFoldStreak: 0,
      status: "running",
      errorMessage: null,
    });
    expect(out).toMatchObject({
      state: "absent",
      entries: [],
      total: 0,
      truncated: false,
      dropped: 0,
      streak: 0,
      converged: false,
      attribution: null,
    });
  });

  it("列缺失（历史实体/旧投影）⇒ 同样 absent，而不是 empty", () => {
    const out = projectContextFolds({ status: "succeeded" });
    expect(out.state).toBe("absent");
  });

  it("列是空数组 ⇒ empty（与 absent 可分辨：写入过、只是没有行）", () => {
    const out = projectContextFolds({
      contextFoldLedger: [],
      status: "running",
    });
    expect(out.state).toBe("empty");
    expect(out.total).toBe(0);
  });

  it("列不是数组（坏值）⇒ absent + 不抛", () => {
    const out = projectContextFolds({
      contextFoldLedger: { nope: 1 },
      status: "running",
    });
    expect(out.state).toBe("absent");
    expect(out.total).toBe(0);
  });

  it("有行 ⇒ present，且响应键集逐字固定", () => {
    const out = projectContextFolds({
      contextFoldLedger: [ledgerRow()],
      contextFoldStreak: 1,
      status: "running",
    });
    expect(out.state).toBe("present");
    expect(Object.keys(out).sort()).toEqual(RESPONSE_KEYS);
  });
});

describe("C3 · 白名单投影（坏值/缺字段/超长）", () => {
  it("条目键集逐字固定：写入侧的额外列（原始正文/密钥）一个字都不出网", () => {
    const out = projectContextFolds({
      contextFoldLedger: [ledgerRow()],
      status: "running",
    });
    expect(Object.keys(out.entries[0]).sort()).toEqual(ENTRY_KEYS);
    expect(JSON.stringify(out)).not.toContain("原始正文");
    expect(JSON.stringify(out)).not.toContain("sk-live-should-not-leak");
  });

  it("数字坏值 ⇒ null（绝不填 0 冒充实测）", () => {
    const entry = projectContextFoldEntry(
      ledgerRow({
        tokensBefore: "abc",
        tokensAfter: Number.NaN,
        foldedMessages: -1,
        maxTokens: null,
        streakAfter: undefined,
      }),
    );
    expect(entry).toMatchObject({
      tokensBefore: null,
      tokensAfter: null,
      foldedMessages: null,
      maxTokens: null,
      streakAfter: null,
    });
    // turnSeq 合法 ⇒ 整行仍然保留（只是那几个数字不可用）。
    expect(entry?.turnSeq).toBe(7);
  });

  it("缺 turnSeq / 非对象行 ⇒ 整行丢弃并计数", () => {
    const out = projectContextFolds({
      contextFoldLedger: [
        ledgerRow(),
        { turnSeq: null, tokensBefore: 1 },
        { turnSeq: "abc" },
        null,
        "not-an-row",
      ],
      status: "running",
    });
    expect(out.entries).toHaveLength(1);
    expect(out.dropped).toBe(4);
    expect(out.total).toBe(5);
  });

  it("turnSeq=0 视为坏值（轮次是 step seq，从 1 起）", () => {
    expect(projectContextFoldEntry(ledgerRow({ turnSeq: 0 }))).toBeNull();
  });

  it("foldedToolCallIds：过滤非字符串/空白，保序，超量截断到上限", () => {
    const ids = [
      "a",
      "",
      "  ",
      42,
      null,
      { x: 1 },
      "b",
      ...Array.from({ length: 80 }, (_, i) => `c${i}`),
    ];
    const entry = projectContextFoldEntry(
      ledgerRow({ foldedToolCallIds: ids }),
    );
    expect(entry?.foldedToolCallIds.slice(0, 2)).toEqual(["a", "b"]);
    expect(entry?.foldedToolCallIds).toHaveLength(
      CONTEXT_FOLD_TOOL_CALL_IDS_MAX,
    );
  });

  it("foldedToolCallIds 不是数组 ⇒ 空数组（不伪造占位值）", () => {
    const entry = projectContextFoldEntry(
      ledgerRow({ foldedToolCallIds: "call-a" }),
    );
    expect(entry?.foldedToolCallIds).toEqual([]);
  });

  it("digestHash 超长截断到上限；空白/缺省 ⇒ null", () => {
    const entry = projectContextFoldEntry(
      ledgerRow({ digestHash: "d".repeat(500) }),
    );
    expect(entry?.digestHash).toHaveLength(128);
    expect(
      projectContextFoldEntry(ledgerRow({ digestHash: "   " }))?.digestHash,
    ).toBeNull();
  });
});

describe("C3 · 有界读侧（默认最近 N 条 + truncated）", () => {
  const rows = Array.from({ length: 120 }, (_, i) =>
    ledgerRow({ turnSeq: i + 1, streakAfter: 0 }),
  );

  it("默认限制：120 行只回最近 5 条（升序、最新在末尾），truncated=true", () => {
    const out = projectContextFolds({
      contextFoldLedger: rows,
      status: "running",
    });
    expect(out.limit).toBe(CONTEXT_FOLD_DEFAULT_LIMIT);
    expect(out.entries).toHaveLength(CONTEXT_FOLD_DEFAULT_LIMIT);
    expect(out.entries.map((e) => e.turnSeq)).toEqual([
      116, 117, 118, 119, 120,
    ]);
    expect(out.total).toBe(120);
    expect(out.truncated).toBe(true);
  });

  it("行数不足上限时 truncated=false（不谎报被截断）", () => {
    const out = projectContextFolds({
      contextFoldLedger: rows.slice(0, 3),
      status: "running",
    });
    expect(out.entries).toHaveLength(3);
    expect(out.truncated).toBe(false);
  });

  it("limit 归一：合法值生效，0/负数/非数回落默认，超上限钳到 20（不 400）", () => {
    const ledger = { contextFoldLedger: rows, status: "running" };
    expect(projectContextFolds(ledger, "3").limit).toBe(3);
    expect(projectContextFolds(ledger, "3").entries).toHaveLength(3);
    expect(projectContextFolds(ledger, "0").limit).toBe(
      CONTEXT_FOLD_DEFAULT_LIMIT,
    );
    expect(projectContextFolds(ledger, "-4").limit).toBe(
      CONTEXT_FOLD_DEFAULT_LIMIT,
    );
    expect(projectContextFolds(ledger, "abc").limit).toBe(
      CONTEXT_FOLD_DEFAULT_LIMIT,
    );
    expect(projectContextFolds(ledger, "").limit).toBe(
      CONTEXT_FOLD_DEFAULT_LIMIT,
    );
    expect(projectContextFolds(ledger, "999999").limit).toBe(
      CONTEXT_FOLD_MAX_LIMIT,
    );
    expect(projectContextFolds(ledger, 7).limit).toBe(7);
  });

  it("坏行不占用 quota：丢 2 行坏值后仍回满 limit 条合法行", () => {
    const ledger = [
      ...rows.slice(0, CONTEXT_FOLD_DEFAULT_LIMIT),
      { turnSeq: null },
      { turnSeq: "x" },
    ];
    const out = projectContextFolds({
      contextFoldLedger: ledger,
      status: "running",
    });
    expect(out.entries).toHaveLength(CONTEXT_FOLD_DEFAULT_LIMIT);
    expect(out.dropped).toBe(2);
    expect(out.truncated).toBe(false);
  });
});

describe("C3 · 成因归因（受控码，只认行首前缀）", () => {
  it("context_not_converging + failed ⇒ converged=true，码与原文都给出", () => {
    const message =
      "context_not_converging: 连续 2 轮折叠后仍超窗（folded=6，tokensAfter≈21400 > 窗口 24000）";
    const out = projectContextFolds({
      contextFoldLedger: [ledgerRow({ streakAfter: 2 })],
      contextFoldStreak: 2,
      status: "failed",
      errorMessage: message,
    });
    expect(out.converged).toBe(true);
    expect(out.streak).toBe(2);
    expect(out.streakLimit).toBe(CONTEXT_FOLD_STREAK_LIMIT);
    expect(out.attribution).toEqual({
      code: "context_not_converging",
      detail: message,
    });
  });

  it("context_unrecoverable 可归因但**不**算 converged（那是「折不动」，不是「折了没用」）", () => {
    const out = projectContextFolds({
      contextFoldLedger: [],
      status: "failed",
      errorMessage:
        "context_unrecoverable: 实测 prompt 30000 + 预留 8000 > 窗口 24000，且折叠 0 条",
    });
    expect(out.attribution?.code).toBe("context_unrecoverable");
    expect(out.converged).toBe(false);
  });

  it("同一串字出现在正文中间 ⇒ 不归因（只认行首前缀）", () => {
    const out = projectContextFolds({
      status: "failed",
      errorMessage: "用户说 context_not_converging: 是什么意思？",
    });
    expect(out.attribution).toBeNull();
  });

  it("前缀命中但状态不是 failed ⇒ 不标 converged（终态才是收敛）", () => {
    const out = projectContextFolds({
      status: "running",
      errorMessage: "context_not_converging: 连续 1 轮…",
    });
    expect(out.attribution?.code).toBe("context_not_converging");
    expect(out.converged).toBe(false);
  });

  it("其它失败（provider 故障）⇒ attribution=null（不冒充上下文归因）", () => {
    const out = projectContextFolds({
      status: "failed",
      errorMessage: "LLM call failed: bad gateway",
    });
    expect(out.attribution).toBeNull();
    expect(out.converged).toBe(false);
  });

  it("全角冒号形态也可归因（写入口历史行出现过全角分隔）", () => {
    const out = projectContextFolds({
      status: "failed",
      errorMessage: "context_not_converging：连续 2 轮折叠后仍超窗",
    });
    expect(out.attribution?.code).toBe("context_not_converging");
  });
});

describe("C3 · 写入口与投影的白名单常量同源（静态护栏）", () => {
  const runtimeSource = readFileSync(
    join(__dirname, "..", "runtime", "agent-runtime.service.ts"),
    "utf8",
  );

  it("runtime 里确实用这两个前缀写 errorMessage（投影的码表不是凭空造的）", () => {
    expect(runtimeSource).toContain("`context_not_converging: ");
    expect(runtimeSource).toContain("`context_unrecoverable: ");
  });

  it("streak 熔断阈值仍是 2（投影透出的 streakLimit 与熔断口径同源）", () => {
    expect(CONTEXT_FOLD_STREAK_LIMIT).toBe(2);
  });
});
