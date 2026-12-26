import { Logger } from "@nestjs/common";
import { DataSource, EntityManager, In } from "typeorm";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentSession } from "../../agent/entities/agent-session.entity";
import { AuditService } from "../../audit/audit.service";
import { AuditLog } from "../../audit/entities/audit-log.entity";
import { UserRole } from "../../users/entities/user.entity";
import { AgentPlanService } from "../agent-plan.service";
import { AgentPlanCard } from "../entities/agent-plan-card.entity";
import { checkWithinPlanGrant, computePlanDigest } from "../plan-grant-guard";

const owner: AuthUser = {
  id: 7,
  username: "dev",
  role: UserRole.USER,
  email: "dev@example.org",
  isActive: true,
};
const scope = {
  tools: ["edit", "create"],
  pathPrefixes: ["/src", "/test"],
  resourceTypes: ["file", "directory"],
  maxSideEffects: 3,
};
const sid = "session-1";
const cid = "card-1";
const steps = [
  { title: "edit", detail: "patch" },
  { title: "check", detail: "" },
];
const digest = computePlanDigest(steps, ["file"], ["write"]);
const invalid = { errorCode: "AGENT_PLAN_INVALID_STATE" };
const draft = {
  steps,
  resources: ["file"],
  sideEffects: ["write"],
  allowedScope: scope,
};
const proposed = { id: cid, status: "proposed", version: 4 } as const;
const activeStatus = In(["proposed", "approved"]);
const noGrant = { card: null, grant: null };

function fixture() {
  // 仅使用未初始化的 TypeORM 对象承载强类型替身；不连接数据库。
  const db = new DataSource({ type: "postgres" });
  const cards = db.getRepository(AgentPlanCard);
  const sessions = db.getRepository(AgentSession);
  const audit = new AuditService(db.getRepository(AuditLog), db);
  const log = jest.spyOn(audit, "log").mockResolvedValue(undefined);
  const session = new AgentSession();
  session.id = sid;
  session.createdBy = "user:7";
  session.kind = "chat";
  session.contextJson = null;
  const findSession = jest
    .spyOn(sessions, "findOneBy")
    .mockResolvedValue(session);
  const card: AgentPlanCard = {
    ...draft,
    ...proposed,
    sessionId: sid,
    baseMode: "chat",
    planDigest: digest,
    approvedBy: null,
    approvedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const findCard = jest.spyOn(cards, "findOneBy").mockResolvedValue(card);
  const active = jest.spyOn(cards, "findOne").mockResolvedValue(card);
  jest
    .spyOn(cards, "create")
    .mockImplementation((row) => Object.assign(new AgentPlanCard(), row));
  const save = jest
    .spyOn(cards, "save")
    .mockImplementation(async (row) =>
      Object.assign(new AgentPlanCard(), row, { id: cid }),
    );
  const update = jest
    .spyOn(cards, "update")
    .mockImplementation(async (_, patch) => {
      const { version, ...fields } = patch;
      expect(typeof version === "function" && version()).toBe("version + 1");
      // 保持读到的旧版本不变，仅后续查询可见新版本。
      const next = Object.assign(new AgentPlanCard(), card, fields, {
        version: card.version + 1,
      });
      findCard.mockResolvedValue(next);
      active.mockResolvedValue(next.status === "approved" ? next : null);
      return { affected: 1, raw: [], generatedMaps: [] };
    });
  const query = jest.spyOn(db, "query").mockResolvedValue([]);
  const txQuery = jest.spyOn(db.manager, "query").mockResolvedValue([]);
  type Work<T> = (manager: EntityManager) => Promise<T>;
  db.transaction = <T>(work: string | Work<T>, run?: Work<T>) => {
    if (typeof work === "function") return work(db.manager);
    if (run) return run(db.manager);
    throw new Error("missing transaction callback");
  };
  const service = new AgentPlanService(cards, sessions, audit, db);
  const reads = { findSession, findCard, active };
  const writes = { save, update, query, txQuery, log };
  return { service, card, session, ...reads, ...writes };
}

describe("AgentPlanService", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("normalizes steps, records the base mode and reuses the active proposal on retry", async () => {
    const { service, active, save, query, log } = fixture();
    active.mockResolvedValueOnce(null);
    const dto = { ...draft, steps: [steps[0], { title: "check" }] };
    const created = await service.enterPlanMode(sid, owner, dto);
    expect(created).toMatchObject({
      ...draft,
      ...proposed,
      planDigest: digest,
      version: 1,
      baseMode: "chat",
    });
    const context = { planIdentity: "plan", planBaseMode: "chat" };
    const params = [sid, "plan", JSON.stringify(context), expect.any(Array)];
    expect(query.mock.calls[0][1]).toEqual(params);
    expect(log.mock.calls[0][0]).toMatchObject({
      action: "agent-plan.enter",
      resourceId: cid,
      detail: { baseMode: "chat", steps: 2 },
    });
    active.mockResolvedValue(Object.assign(new AgentPlanCard(), created));
    await expect(
      service.enterPlanMode(sid, owner, { goal: "unrelated" }),
    ).resolves.toEqual(created);
    expect(active).toHaveBeenCalledWith({
      where: { sessionId: sid, status: activeStatus },
      order: { createdAt: "DESC" },
    });
    for (const write of [save, query, log])
      expect(write).toHaveBeenCalledTimes(1);
  });

  it.each([
    { saved: "chat", goal: " audit  ", baseMode: "chat", title: "audit" },
    { saved: null, goal: undefined, baseMode: "build", title: "计划方案" },
  ])("restores $baseMode", async ({ saved, goal, baseMode, title }) => {
    const { session, active, service } = fixture();
    session.kind = "plan";
    session.contextJson = saved ? { planBaseMode: saved } : null;
    active.mockResolvedValue(null);
    await expect(
      service.enterPlanMode(sid, owner, { goal, steps: [] }),
    ).resolves.toMatchObject({
      baseMode,
      steps: [{ title, detail: "" }],
      resources: [],
      sideEffects: [],
      allowedScope: { tools: [], pathPrefixes: [] },
    });
  });

  it("approves once under the old version, persists a usable narrowed grant and returns it on read", async () => {
    const { service, session, update, txQuery, log } = fixture();
    const detail = { tools: ["edit"], pathPrefixes: ["/src"] };
    const allowedScope = {
      ...detail,
      resourceTypes: ["file"],
      maxSideEffects: 1,
    };
    const approval = { digest, allowedScope };
    const approved = await service.approveCard(cid, owner, approval);
    expect(update.mock.calls[0][0]).toEqual(proposed);
    const metadata = { version: 5, approvedBy: "user:7", allowedScope };
    expect(approved).toMatchObject({
      ...metadata,
      status: "approved",
      approvedAt: expect.any(Date),
    });
    const params: unknown = txQuery.mock.calls[0][1];
    if (!Array.isArray(params) || typeof params[1] !== "string")
      throw new Error("missing grant JSON");
    expect(params[0]).toBe(sid);
    session.contextJson = { planIdentity: "plan", ...JSON.parse(params[1]) };
    const current = await service.getActive(sid, owner);
    expect(current.card).toEqual(approved);
    expect(current.grant).toMatchObject({
      cardId: cid,
      digest,
      ...metadata,
      approvedAt: approved.approvedAt?.toISOString(),
    });
    const check = (toolName: string) =>
      checkWithinPlanGrant({
        sessionId: sid,
        contextJson: session.contextJson,
        toolName,
        args: { path: "/src/index.ts" },
      });
    expect(check("edit").allowed).toBe(true);
    expect(check("create").reasonCode).toBe("PLAN_GRANT_SCOPE_DENIED");
    await expect(service.approveCard(cid, owner, { digest })).resolves.toEqual(
      approved,
    );
    expect(log.mock.calls[0][0].detail).toEqual(detail);
    for (const write of [update, txQuery, log])
      expect(write).toHaveBeenCalledTimes(1);
  });

  it("defaults missing lists to empty and inherits the proposal limit", async () => {
    const { service, card } = fixture();
    card.allowedScope = { maxSideEffects: 2 };
    const dto = { digest, allowedScope: {} };
    const result = await service.approveCard(cid, owner, dto);
    expect(result.allowedScope).toEqual({
      tools: [],
      pathPrefixes: [],
      maxSideEffects: 2,
    });
  });

  it.each([
    { tools: ["edit", "delete"] },
    { pathPrefixes: ["/"] },
    { resourceTypes: ["project"] },
    { maxSideEffects: 4 },
  ])("rejects a wider scope %j before writing", async (allowedScope) => {
    const { service, update, txQuery, log } = fixture();
    await expect(
      service.approveCard(cid, owner, { digest, allowedScope }),
    ).rejects.toMatchObject({ errorCode: "AGENT_PLAN_SCOPE_WIDENED" });
    for (const write of [update, txQuery, log])
      expect(write).not.toHaveBeenCalled();
  });

  it.each([
    { status: "proposed", change: "resources" },
    { status: "proposed", change: "digest" },
    { status: "approved", change: "digest" },
  ] as const)(
    "checks $change against the submitted digest even when $status",
    async ({ status, change }) => {
      const { card, service, update, txQuery } = fixture();
      card.status = status;
      if (change === "resources") card.resources = ["other"];
      else card.planDigest = "stale";
      await expect(
        service.approveCard(cid, owner, { digest }),
      ).rejects.toMatchObject({ errorCode: "AGENT_PLAN_DIGEST_MISMATCH" });
      expect(update).not.toHaveBeenCalled();
      expect(txQuery).not.toHaveBeenCalled();
    },
  );

  it("allows admin rejection, retains history but blocks further decisions", async () => {
    const { service, update, log } = fixture();
    const admin = { ...owner, id: 9, username: "admin", role: UserRole.ADMIN };
    const rejected = await service.rejectCard(cid, admin);
    expect(rejected).toMatchObject({ status: "rejected", version: 5 });
    expect(update.mock.calls[0][0]).toEqual(proposed);
    await expect(service.getCard(cid, owner)).resolves.toEqual(rejected);
    await expect(service.getActive(sid, owner)).resolves.toEqual(noGrant);
    await expect(
      service.approveCard(cid, owner, { digest }),
    ).rejects.toMatchObject(invalid);
    await expect(service.rejectCard(cid, owner)).rejects.toMatchObject(invalid);
    expect(update).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatchObject({
      action: "agent-plan.reject",
      userId: 9,
    });
  });

  it.each(["approve", "reject", "exit"])(
    "aborts %s without grant or audit on a lost conditional update",
    async (operation) => {
      const { service, update, txQuery, query, log } = fixture();
      const affected = operation === "exit" ? 0 : undefined;
      update.mockResolvedValueOnce({ affected, raw: [], generatedMaps: [] });
      const pending =
        operation === "exit"
          ? service.exitPlanMode(sid, owner)
          : operation === "approve"
            ? service.approveCard(cid, owner, { digest })
            : service.rejectCard(cid, owner);
      await expect(pending).rejects.toMatchObject(invalid);
      for (const write of [query, txQuery, log])
        expect(write).not.toHaveBeenCalled();
    },
  );

  it.each([
    { base: "chat", saved: null, expected: "chat" },
    { base: "", saved: "employee_chat", expected: "employee_chat" },
    { base: "", saved: null, expected: "build" },
  ])(
    "exits approved card, restores $expected and clears plan keys",
    async ({ base, saved, expected }) => {
      const { service, session, card, update, txQuery } = fixture();
      session.kind = "plan";
      session.contextJson = saved ? { planBaseMode: saved } : null;
      card.status = "approved";
      card.baseMode = base;
      await expect(service.exitPlanMode(sid, owner)).resolves.toEqual({
        exited: true,
        cardId: cid,
      });
      const filter = { id: cid, status: activeStatus };
      expect(update.mock.calls[0][0]).toEqual(filter);
      const cleanup = "- 'planGrant' - 'planIdentity' - 'planBaseMode'";
      expect(txQuery).toHaveBeenCalledWith(expect.stringContaining(cleanup), [
        sid,
        expected,
      ]);
      await expect(service.getCard(cid, owner)).resolves.toMatchObject({
        status: "exited",
        version: 5,
      });
    },
  );

  it("cleans a stale grant without creating an exit event when no card is active", async () => {
    const { service, session, active, update, query, log } = fixture();
    active.mockResolvedValue(null);
    session.contextJson = { planGrant: { cardId: cid, grantHash: "old" } };
    const { grant } = await service.getActive(sid, owner);
    expect(grant).toMatchObject({ version: 0, digest: "", allowedScope: {} });
    await expect(service.exitPlanMode(sid, owner)).resolves.toEqual({
      exited: false,
      cardId: null,
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("- 'planGrant'"),
      [sid, "chat"],
    );
    expect(update).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it.each(["bad", {}, { cardId: cid }])(
    "ignores malformed grant %j",
    async (planGrant) => {
      const { service, session } = fixture();
      session.contextJson = { planGrant };
      await expect(service.getActive(sid, owner)).resolves.toMatchObject({
        grant: null,
      });
    },
  );

  it("treats orphan and missing cards alike and stops before writing to missing sessions", async () => {
    const { service, findSession, findCard, save, update } = fixture();
    findSession.mockResolvedValue(null);
    const missing = {
      errorCode: "AGENT_PLAN_CARD_NOT_FOUND",
      params: { cardId: cid },
    };
    await expect(service.enterPlanMode(sid, owner, {})).rejects.toMatchObject({
      errorCode: "AGENT_PLAN_SESSION_NOT_FOUND",
    });
    await expect(service.rejectCard(cid, owner)).rejects.toMatchObject(missing);
    findCard.mockResolvedValue(null);
    await expect(service.getCard(cid, owner)).rejects.toMatchObject(missing);
    expect(save).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("denies a non-owner and an absent viewer before any write", async () => {
    const { service, update, save } = fixture();
    const denied = { errorCode: "AGENT_SESSION_NOT_FOUND" };
    await expect(service.enterPlanMode(sid, null, {})).rejects.toMatchObject(
      denied,
    );
    await expect(
      service.rejectCard(cid, { ...owner, id: 10, username: "other" }),
    ).rejects.toMatchObject(denied);
    expect(save).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("keeps the approved proposal when the audit sink fails", async () => {
    const { service, log, txQuery } = fixture();
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    log.mockRejectedValueOnce(new Error("sink unavailable"));
    await expect(
      service.approveCard(cid, owner, { digest }),
    ).resolves.toMatchObject({ status: "approved", allowedScope: scope });
    expect(txQuery).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("sink unavailable"),
    );
  });
});
