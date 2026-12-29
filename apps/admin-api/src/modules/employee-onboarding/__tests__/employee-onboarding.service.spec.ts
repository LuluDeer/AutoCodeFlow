import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeOnboardingService } from "../employee-onboarding.service";
import {
  buildHeuristicOnboardingDraft,
  signOnboardingDraftToken,
  verifyOnboardingDraftToken,
} from "../onboarding-draft.util";

const SECRET = "onboarding-test-secret-0123456789abcdef";
const USER: AuthUser = {
  id: 7,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const CAPS = [
  { key: "alert.triage", label: "告警分诊", description: "告警分类与分诊" },
  { key: "kb.search", label: "知识库检索", description: "检索知识库文档" },
];

const DESCRIPTION = "每天早上 9 点总结昨日告警，并查询知识库";

interface RepoRow {
  key: string;
  label?: string;
  description?: string;
}

function makeCapabilityRepo(rows: RepoRow[]) {
  return {
    find: jest.fn(async (options?: { where?: Record<string, unknown> }) => {
      const keyCond = options?.where?.key as { _value?: string[] } | undefined;
      if (keyCond && Array.isArray(keyCond._value)) {
        return rows.filter((row) => keyCond._value?.includes(row.key));
      }
      return rows;
    }),
  };
}

function makeService(options: { ai?: unknown; rows?: RepoRow[] } = {}) {
  const repo = makeCapabilityRepo(options.rows ?? CAPS);
  const employees = {
    create: jest.fn(async (dto: Record<string, unknown>) => ({
      id: "emp-1",
      ...dto,
    })),
    archive: jest.fn(async () => ({})),
  };
  const versions = {
    createDraft: jest.fn(
      async (employeeId: string, dto: Record<string, unknown>) => ({
        id: "ver-1",
        employeeId,
        ...dto,
      }),
    ),
  };
  const config = {
    get: jest.fn((key: string) =>
      key === "jwt.refreshSecret" ? SECRET : undefined,
    ),
  };
  const ai = options.ai ?? null;
  const audit = { log: jest.fn(async () => undefined) };
  const service = new EmployeeOnboardingService(
    repo as never,
    employees as never,
    versions as never,
    config as never,
    ai as never,
    audit as never,
  );
  return { service, repo, employees, versions, config, audit };
}

function aiReturning(content: string) {
  return {
    chatMultimodal: jest.fn(async () => ({
      content,
      usage: { tokensIn: 1, tokensOut: 1 },
      model: "test-model",
    })),
  };
}

describe("EmployeeOnboardingService.createDraft", () => {
  it("falls back to the heuristic draft when AI is absent", async () => {
    const { service } = makeService({ ai: null });
    const draft = await service.createDraft({ description: DESCRIPTION });
    expect(draft.source).toBe("heuristic");
    expect(draft.capabilitySet).toEqual(["kb.search", "alert.triage"]);
    expect(draft.triggerConfig[0]?.expression).toBe("0 9 * * *");
    const payload = verifyOnboardingDraftToken(draft.draftId, SECRET);
    expect(payload).not.toBeNull();
    expect(payload?.name).toBe(draft.name);
    expect(payload?.capabilitySet).toEqual(draft.capabilitySet);
    expect(payload?.projectId).toBeNull();
  });

  it("uses AI output when valid and filters unknown capability keys", async () => {
    const ai = aiReturning(
      JSON.stringify({
        name: "告警小助",
        title: "告警值守",
        personaPrompt: "每天汇总告警并提醒我",
        capabilitySet: ["alert.triage", "bogus.key"],
        triggerConfig: [
          { kind: "cron", expression: "0 9 * * *", timezone: "Asia/Shanghai" },
        ],
      }),
    );
    const { service } = makeService({ ai });
    const draft = await service.createDraft({
      description: "每天早上汇总告警",
    });
    expect(ai.chatMultimodal).toHaveBeenCalledTimes(1);
    expect(draft.source).toBe("ai");
    expect(draft.name).toBe("告警小助");
    expect(draft.capabilitySet).toEqual(["alert.triage"]);
    expect(draft.grantRequests.map((g) => g.capabilityKey)).toEqual([
      "alert.triage",
    ]);
  });

  it("falls back to heuristic when AI throws or returns invalid JSON", async () => {
    const failingAi = {
      chatMultimodal: jest.fn(async () => {
        throw new Error("provider down");
      }),
    };
    const first = await makeService({ ai: failingAi }).service.createDraft({
      description: DESCRIPTION,
    });
    expect(first.source).toBe("heuristic");

    const garbageAi = aiReturning("not json at all");
    const second = await makeService({ ai: garbageAi }).service.createDraft({
      description: DESCRIPTION,
    });
    expect(second.source).toBe("heuristic");
  });

  it("rejects an empty description", async () => {
    const { service } = makeService();
    await expect(
      service.createDraft({ description: "   " }),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
  });
});

describe("EmployeeOnboardingService.applyDraft", () => {
  it("creates a draft employee + draft version and audits the apply", async () => {
    const { service, employees, versions, audit } = makeService();
    const draft = await service.createDraft({ description: DESCRIPTION });
    const result = await service.applyDraft(
      draft.draftId,
      { confirmName: "确认后的名字" },
      USER,
    );
    expect(result).toEqual({
      employeeId: "emp-1",
      versionId: "ver-1",
      pendingGrants: draft.capabilitySet,
    });
    expect(employees.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "确认后的名字",
        title: draft.title,
      }),
      USER,
    );
    expect(versions.createDraft).toHaveBeenCalledWith(
      "emp-1",
      expect.objectContaining({
        personaPrompt: draft.personaPrompt,
        capabilitySet: draft.capabilitySet,
        triggerConfig: draft.triggerConfig,
      }),
      USER,
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee_onboarding.apply",
        resourceId: "emp-1",
        userId: USER.id,
      }),
    );
  });

  it("accepts a subset and an explicit empty set of capabilities", async () => {
    const { service, versions } = makeService();
    const draft = await service.createDraft({ description: DESCRIPTION });
    const subset = await service.applyDraft(
      draft.draftId,
      { acceptCapabilityKeys: ["kb.search"] },
      USER,
    );
    expect(subset.pendingGrants).toEqual(["kb.search"]);
    expect(versions.createDraft).toHaveBeenLastCalledWith(
      "emp-1",
      expect.objectContaining({ capabilitySet: ["kb.search"] }),
      USER,
    );
    const none = await service.applyDraft(
      draft.draftId,
      { acceptCapabilityKeys: [] },
      USER,
    );
    expect(none.pendingGrants).toEqual([]);
    expect(versions.createDraft).toHaveBeenLastCalledWith(
      "emp-1",
      expect.objectContaining({ capabilitySet: [] }),
      USER,
    );
  });

  it("uses the draft name when confirmName is blank", async () => {
    const { service, employees } = makeService();
    const draft = await service.createDraft({ description: DESCRIPTION });
    await service.applyDraft(draft.draftId, { confirmName: "   " }, USER);
    expect(employees.create.mock.calls[0][0].name).toBe(draft.name);
  });

  it("rejects unknown accepted keys with zero writes", async () => {
    const { service, employees, versions } = makeService();
    const draft = await service.createDraft({ description: DESCRIPTION });
    await expect(
      service.applyDraft(
        draft.draftId,
        { acceptCapabilityKeys: ["ghost.key"] },
        USER,
      ),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(employees.create).not.toHaveBeenCalled();
    expect(versions.createDraft).not.toHaveBeenCalled();
  });

  it("rejects a tampered or expired draft token with zero writes", async () => {
    const { service, employees } = makeService();
    const draft = await service.createDraft({ description: DESCRIPTION });
    const [body, sig] = draft.draftId.split(".");
    const flipped = sig.endsWith("A") ? "B" : "A";
    await expect(
      service.applyDraft(`${body}.${sig.slice(0, -1)}${flipped}`, {}, USER),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });

    const payload = verifyOnboardingDraftToken(draft.draftId, SECRET);
    expect(payload).not.toBeNull();
    const expired = signOnboardingDraftToken(
      { ...(payload as NonNullable<typeof payload>), exp: Date.now() - 1 },
      SECRET,
    );
    await expect(service.applyDraft(expired, {}, USER)).rejects.toMatchObject({
      errorCode: "VALIDATION_FAILED",
    });
    expect(employees.create).not.toHaveBeenCalled();
  });

  it("marks expired tokens with params.reason=DRAFT_EXPIRED and tampered ones DRAFT_INVALID", async () => {
    const { service, employees } = makeService();
    const draft = await service.createDraft({ description: DESCRIPTION });
    const payload = verifyOnboardingDraftToken(draft.draftId, SECRET);
    const expired = signOnboardingDraftToken(
      { ...(payload as NonNullable<typeof payload>), exp: Date.now() - 1 },
      SECRET,
    );
    await expect(service.applyDraft(expired, {}, USER)).rejects.toMatchObject({
      errorCode: "VALIDATION_FAILED",
      params: { reason: "DRAFT_EXPIRED" },
    });
    const [body, sig] = draft.draftId.split(".");
    const flipped = sig.endsWith("A") ? "B" : "A";
    await expect(
      service.applyDraft(`${body}.${sig.slice(0, -1)}${flipped}`, {}, USER),
    ).rejects.toMatchObject({
      errorCode: "VALIDATION_FAILED",
      params: { reason: "DRAFT_INVALID" },
    });
    expect(employees.create).not.toHaveBeenCalled();
  });

  it("rejects with zero writes when a draft capability no longer exists", async () => {
    const first = makeService();
    const draft = await first.service.createDraft({ description: DESCRIPTION });
    const second = makeService({ rows: [CAPS[0]] });
    await expect(
      second.service.applyDraft(draft.draftId, {}, USER),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_CAPABILITY_NOT_FOUND" });
    expect(second.employees.create).not.toHaveBeenCalled();
    expect(second.versions.createDraft).not.toHaveBeenCalled();
  });

  it("archives the draft employee when version creation fails", async () => {
    const { service, employees, versions } = makeService();
    const draft = await service.createDraft({ description: DESCRIPTION });
    versions.createDraft.mockRejectedValueOnce(new Error("db down"));
    await expect(service.applyDraft(draft.draftId, {}, USER)).rejects.toThrow(
      "db down",
    );
    expect(employees.archive).toHaveBeenCalledWith("emp-1", USER);
  });
});

describe("EmployeeOnboardingService draft payload parity", () => {
  it("signs a payload matching the heuristic fields", () => {
    const fields = buildHeuristicOnboardingDraft(DESCRIPTION, CAPS);
    expect(fields.source).toBe("heuristic");
    expect(fields.capabilitySet.length).toBeGreaterThan(0);
  });
});
