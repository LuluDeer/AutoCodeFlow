/**
 * R68-C1 / C2（Wave 32）会话读面契约与等待语义对拍。
 *
 * ## 这份 spec 想钉住什么
 *
 * C1 的缺陷形态是「运行时会回、Schema 不含」：`toSessionReadView` 只剥
 * `reviewKey`，其余实体列整行出网，而 `AgentSessionDto` 只声明 22 列 ⇒
 * 生成类型（admin-web `api-types.ts`）与客户端白名单都拿不到 `autoResumeCount` /
 * `contextFoldLedger` 等。所以本测试不逐条 review 字段，而是把
 * **「实体列集合 ⊆ DTO 声明列 ∪ {reviewKey}」做成断言**：新增实体列未登记即红。
 *
 * C2 的缺陷形态是「机器码直出」：客户端把 `auto_resume` 渲染成「等待：auto_resume」，
 * 员工读成「它在等我」。本测试钉住三态分类的**全部未知分支**（一律 `other`、
 * 决不编造 approvalKey、决不产生空白文案）与 `resumeAt` 的三条边界。
 *
 * ## 验证级别
 *
 * 单测 / 内存替身（第 2 级）：不连 PG/Redis、不启 Nest、不跑真实 provider。
 * 真 PG/真会话的端到端（造一次 502 抖动看 60 秒窗口）**未覆盖**，见回报。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { getMetadataArgsStorage } from "typeorm";

import { AgentController } from "../agent.controller";
import { AgentSessionDto } from "../dto/agent-response.dto";
import { AgentSession } from "../entities/agent-session.entity";
import { UserRole } from "../../users/entities/user.entity";
import {
  AUTO_RESUME_DELAY_MS,
  WAITING_FOR_APPROVAL_PREFIX,
  WAITING_FOR_AUTO_RESUME,
  classifyWaitingFor,
  deriveSessionWaitingState,
  waitingForApproval,
} from "../runtime/agent-approval-waiting";

const MODULE_DIR = join(__dirname, "..");
const REPO_APP_DIR = join(__dirname, "../../../../");

/** 实体上的**全部**列名（TypeORM 元数据口径，含 PK / createDate / updateDate）。 */
function entityColumns(): string[] {
  return getMetadataArgsStorage()
    .columns.filter((col) => col.target === AgentSession)
    .map((col) => col.propertyName);
}

/**
 * `AgentSessionDto` 的**声明列**（TypeScript AST 口径）。
 *
 * 为什么不用 `Object.keys(new AgentSessionDto())`：本仓库 `target = ES2021` ⇒
 * `useDefineForClassFields` 为 false ⇒ 无初始化器的类字段**不产生自有属性**，
 * 那样枚举出来恒为 `[]`，断言会变成"永远通过"的假绿。
 */
function dtoDeclaredColumns(): string[] {
  const file = join(MODULE_DIR, "dto/agent-response.dto.ts");
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.ES2021,
    true,
  );
  const names: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isClassDeclaration(statement)) continue;
    if (statement.name?.text !== "AgentSessionDto") continue;
    for (const member of statement.members) {
      if (ts.isPropertyDeclaration(member) && ts.isIdentifier(member.name)) {
        names.push(member.name.text);
      }
    }
  }
  return names;
}

/** DTO 里**只**为读面派生、实体上不存在的列（登记在此即视为已对账）。 */
const DERIVED_READ_FACE_COLUMNS = ["waitingKind", "resumeAt"] as const;

describe("R68-C1：AgentSessionDto 与 agent_sessions 实体列对拍", () => {
  it("实体列集合 ⊆ DTO 声明列 ∪ {reviewKey}（新增列未登记即红）", () => {
    const dto = new Set(dtoDeclaredColumns());
    // reviewKey 是 sop_review 的服务端去重键：实体有、DTO 故意无、读面由
    // toSessionReadView 剥掉。这是**唯一**允许的例外。
    const exempt = new Set(["reviewKey"]);
    const missing = entityColumns().filter(
      (column) => !dto.has(column) && !exempt.has(column),
    );
    expect(missing).toEqual([]);
  });

  it("反方向也收紧：DTO 多出的列只能是登记过的派生读面列", () => {
    const entity = new Set(entityColumns());
    const exempt = new Set<string>(["reviewKey"]);
    const extra = dtoDeclaredColumns().filter(
      (column) =>
        !entity.has(column) &&
        !exempt.has(column) &&
        !(DERIVED_READ_FACE_COLUMNS as readonly string[]).includes(column),
    );
    expect(extra).toEqual([]);
  });

  it("8 个 C1 漏登记列确实在 DTO 里（逐条点名，防止被上面的空集拐过）", () => {
    const dto = new Set(dtoDeclaredColumns());
    for (const column of [
      "titleSource",
      "titleGeneratedAt",
      "titleMessageSeqs",
      "autoResumeCount",
      "backlogReenqueueCount",
      "contextFoldStreak",
      "contextFoldLedger",
      "subagentTimeoutAt",
    ]) {
      expect(dto.has(column)).toBe(true);
    }
  });

  it("DTO 类本身仍是可装饰的类（防改名/防被替换成 interface）", () => {
    // 契约对拍只读源码 AST，这条顺带钉住"它确实是个 @ApiProperty 类"这一前提：
    // 若有人把 AgentSessionDto 改成 interface，openapi 生成会静默退化为无属性。
    expect(typeof AgentSessionDto).toBe("function");
  });

  it("reviewKey 仍是唯一例外，且未被顺手登记进 DTO（去重键不得出网）", () => {
    expect(dtoDeclaredColumns()).not.toContain("reviewKey");
    expect(entityColumns()).toContain("reviewKey");
  });

  it("DTO 声明列数 = 实体列数 - 1（reviewKey）+ 派生 2 列", () => {
    expect(dtoDeclaredColumns()).toHaveLength(
      entityColumns().length - 1 + DERIVED_READ_FACE_COLUMNS.length,
    );
  });
});

describe("R68-C2：waitingFor 三态分类矩阵", () => {
  it("空值族一律 other，且不带 approvalKey（不产生空白文案）", () => {
    for (const raw of [null, undefined, "", "   ", "\t\n"]) {
      const got = classifyWaitingFor(raw as string | null | undefined);
      expect(got).toEqual({ kind: "other" });
      expect(got.approvalKey).toBeUndefined();
      // 空白串不得被 trim 成"有内容"
      expect(JSON.stringify(got)).not.toContain("approvalKey");
    }
  });

  it("auto_resume 精确命中；不做宽容匹配（未知串不得被读成「系统自己走」）", () => {
    expect(classifyWaitingFor(WAITING_FOR_AUTO_RESUME)).toEqual({
      kind: "auto_resume",
    });
    // 前后空白可容忍（DB 列是 varchar，写入侧有 trim 纪律）
    expect(classifyWaitingFor("  auto_resume  ")).toEqual({
      kind: "auto_resume",
    });
    for (const raw of [
      "AUTO_RESUME",
      "Auto_Resume",
      "auto-resume",
      "auto_resume_v2",
    ]) {
      expect(classifyWaitingFor(raw)).toEqual({ kind: "other" });
    }
  });

  it("审批串命中并取出 approvalKey（与 waitingForApproval 同源）", () => {
    expect(classifyWaitingFor(waitingForApproval("apr-x"))).toEqual({
      kind: "approval",
      approvalKey: "apr-x",
    });
    expect(
      classifyWaitingFor(`${WAITING_FOR_APPROVAL_PREFIX}  apr-7bc`),
    ).toEqual({
      kind: "approval",
      approvalKey: "apr-7bc",
    });
  });

  it("前缀后没有键 ⇒ other（没有可操作的键就不声称「在等我」）", () => {
    for (const raw of [
      WAITING_FOR_APPROVAL_PREFIX,
      `${WAITING_FOR_APPROVAL_PREFIX} `,
      `${WAITING_FOR_APPROVAL_PREFIX}    `,
    ]) {
      expect(classifyWaitingFor(raw)).toEqual({ kind: "other" });
    }
  });

  it("真实存在但未登记的等待原因一律 other（不猜、不改写）", () => {
    for (const raw of [
      "等待执行器 asg-123 澄清回复",
      "等待人工补充上下文",
      "waiting-for-something",
      "auto_resume 之后又失败了",
    ]) {
      const got = classifyWaitingFor(raw);
      expect(got).toEqual({ kind: "other" });
      expect(got.approvalKey).toBeUndefined();
    }
  });
});

describe("R68-C2：resumeAt 派生边界", () => {
  const updatedAt = new Date("2026-12-26T03:00:00.000Z");

  it("auto_resume ⇒ resumeAt = updatedAt + 60s（精确毫秒）", () => {
    const got = deriveSessionWaitingState({
      waitingFor: WAITING_FOR_AUTO_RESUME,
      updatedAt,
    });
    expect(got.waitingKind).toBe("auto_resume");
    expect(got.resumeAt).toBeInstanceOf(Date);
    expect(got.resumeAt!.getTime()).toBe(
      updatedAt.getTime() + AUTO_RESUME_DELAY_MS,
    );
    expect(got.approvalKey).toBeUndefined();
  });

  it("只在该 kind 下给：审批/未知/空 一律 resumeAt=null（哪怕 updatedAt 有效）", () => {
    for (const waitingFor of [
      waitingForApproval("apr-1"),
      "等待执行器 asg-1 澄清回复",
      null,
      "",
    ]) {
      const got = deriveSessionWaitingState({ waitingFor, updatedAt });
      expect(got.resumeAt).toBeNull();
    }
  });

  it("updatedAt 缺失/不可解析 ⇒ resumeAt=null（宁可没有倒计时，也不编时刻）", () => {
    for (const bad of [null, undefined, "not-a-date", new Date("Invalid")]) {
      const got = deriveSessionWaitingState({
        waitingFor: WAITING_FOR_AUTO_RESUME,
        updatedAt: bad as never,
      });
      expect(got.waitingKind).toBe("auto_resume");
      expect(got.resumeAt).toBeNull();
    }
  });

  it("ISO 串形态的 updatedAt 也被正确换算（服务端缓存/序列化回来的形状）", () => {
    const got = deriveSessionWaitingState({
      waitingFor: WAITING_FOR_AUTO_RESUME,
      updatedAt: "2026-12-26T03:00:00.000Z",
    });
    expect(got.resumeAt!.toISOString()).toBe("2026-12-26T03:01:00.000Z");
  });

  it("审批等待同时返回 approvalKey（客户端不需要再解析前缀）", () => {
    const got = deriveSessionWaitingState({
      waitingFor: waitingForApproval("apr-x"),
      updatedAt,
    });
    expect(got).toEqual({
      waitingKind: "approval",
      approvalKey: "apr-x",
      resumeAt: null,
    });
  });
});

describe("R68-C2：常量与运行时同源（防前缀/延迟漂移）", () => {
  const runtimeSource = readFileSync(
    join(MODULE_DIR, "runtime/agent-runtime.service.ts"),
    "utf8",
  );

  it("WAITING_FOR_AUTO_RESUME 与 AUTO_RESUME_WAITING_FOR 同值", () => {
    const m = runtimeSource.match(
      /export const AUTO_RESUME_WAITING_FOR\s*=\s*["']([^"']+)["']/,
    );
    // 常量没找到时**必须红**：说明运行时改了导出名/取值形态，本文件的副本失去锚点。
    expect(m).not.toBeNull();
    expect(WAITING_FOR_AUTO_RESUME).toBe(m![1]);
  });

  it("AUTO_RESUME_DELAY_MS 与 RESUME_LLM_DELAY_MS 同值（60s 窗口不得单方面改）", () => {
    const m = runtimeSource.match(
      /const RESUME_LLM_DELAY_MS\s*=\s*([\d_]+)\s*;/,
    );
    expect(m).not.toBeNull();
    expect(AUTO_RESUME_DELAY_MS).toBe(Number(m![1].replace(/_/g, "")));
  });
});

describe("R68-C2：读面接线（toSessionReadView 派生 + reviewKey 闸不动）", () => {
  function harness(sessionRow: Record<string, unknown>) {
    const sessions = {
      requireById: jest.fn(async () => sessionRow),
      listSteps: jest.fn(async () => []),
      listToolCalls: jest.fn(async () => []),
      findChildren: jest.fn(async () => []),
      list: jest.fn(async () => ({ items: [sessionRow], total: 1 })),
    };
    const ctl = new AgentController(
      sessions as never,
      { resolveBudget: jest.fn() } as never,
      {} as never,
      {} as never,
    );
    return { ctl, sessions };
  }

  const admin = { username: "admin", role: UserRole.ADMIN } as never;
  const updatedAt = new Date("2026-12-26T03:00:00.000Z");

  it("detail：auto_resume 会话带上 waitingKind/resumeAt，reviewKey 仍不出网", async () => {
    const { ctl } = harness({
      id: "11111111-1111-4111-8111-111111111111",
      status: "waiting_input",
      waitingFor: WAITING_FOR_AUTO_RESUME,
      updatedAt,
      autoResumeCount: 1,
      reviewKey: "deadbeef",
    });

    const out = await ctl.detail("11111111-1111-4111-8111-111111111111", admin);

    expect(out.session.waitingKind).toBe("auto_resume");
    expect(out.session.resumeAt).toBeInstanceOf(Date);
    expect((out.session.resumeAt as Date).getTime()).toBe(
      updatedAt.getTime() + AUTO_RESUME_DELAY_MS,
    );
    // C1 列在 detail 上确实出网（DTO 只是登记，不改运行时形状）
    expect(out.session.autoResumeCount).toBe(1);
    // 唯一防去重键出网的闸仍然在
    expect("reviewKey" in out.session).toBe(false);
  });

  it("detail：审批等待 ⇒ waitingKind=approval + approvalKey，resumeAt=null", async () => {
    const { ctl } = harness({
      id: "22222222-2222-4222-8222-222222222222",
      status: "waiting_input",
      waitingFor: waitingForApproval("apr-x"),
      updatedAt,
    });

    const out = await ctl.detail("22222222-2222-4222-8222-222222222222", admin);

    expect(out.session.waitingKind).toBe("approval");
    expect(out.session.approvalKey).toBe("apr-x");
    expect(out.session.resumeAt).toBeNull();
  });

  it("list：每一行都过同一派生（一处改动三面一致）", async () => {
    const { ctl } = harness({
      id: "33333333-3333-4333-8333-333333333333",
      status: "waiting_input",
      waitingFor: WAITING_FOR_AUTO_RESUME,
      updatedAt,
      reviewKey: "deadbeef",
    });

    const out = await ctl.list(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      admin,
    );

    expect(out.items).toHaveLength(1);
    expect(out.items[0].waitingKind).toBe("auto_resume");
    expect(out.items[0].resumeAt).toBeInstanceOf(Date);
    expect("reviewKey" in out.items[0]).toBe(false);
  });

  it("D17 回归：reviewKey 剥列仍是解构赋值（不是黑名单/白名单）", () => {
    const source = readFileSync(
      join(MODULE_DIR, "agent.controller.ts"),
      "utf8",
    );
    expect(source).toContain(
      "const { reviewKey: _reviewKey, ...view } = session;",
    );
  });

  it("DT0 回归：实体整行出网的前提仍成立（DTO 缺失列会被本 spec 的 C1 段抓住）", () => {
    // 若无派生，DERIVED 列不该出现在实体上（保证它们是纯投影，不是新落库列）
    for (const derived of DERIVED_READ_FACE_COLUMNS) {
      expect(entityColumns()).not.toContain(derived);
    }
  });
});

describe("R68-C1：openapi.json 生成物不得单方面丢列（棘轮）", () => {
  it("已落盘的 AgentSessionDto 属性必须仍是 DTO 声明列的子集", () => {
    // 生成物只在 `npm run swagger:export` 后刷新，本 spec 不落盘、不重导出。
    // 因此这里**不**断言「生成的 ⊆ DTO 声明」的反方向（新增 8 列落盘前必然落后，
    // 那是 swagger:export 的交接项）；只钉住「已生成的不许从 DTO 消失」，
    // 防止有人改列名/删列而忘了重导出，留下一个指向不存在字段的文档。
    const openapiPath = join(REPO_APP_DIR, "openapi.json");
    const raw = JSON.parse(readFileSync(openapiPath, "utf8")) as {
      components?: {
        schemas?: Record<string, { properties?: Record<string, unknown> }>;
      };
    };
    const generated = Object.keys(
      raw.components?.schemas?.AgentSessionDto?.properties ?? {},
    );
    expect(generated.length).toBeGreaterThan(20);
    const declared = new Set(dtoDeclaredColumns());
    const dropped = generated.filter((column) => !declared.has(column));
    expect(dropped).toEqual([]);
  });
});
