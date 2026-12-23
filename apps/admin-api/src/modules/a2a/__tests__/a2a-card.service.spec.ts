/**
 * Agent Card 单测（P0-3）：组织卡不泄漏 + 员工卡只列 E ∩ G。
 */
import { AppError } from "../../../common/errors/app-error";
import { A2aCardService, summarizeDescription } from "../a2a-card.service";
import type { A2aEmployeeAccessService } from "../a2a-employee-access.service";
import { A2A_WORDS } from "../a2a.constants";

function buildService(
  access: Partial<A2aEmployeeAccessService>,
  capabilities: Array<{ key: string; label: string }> = [],
): A2aCardService {
  const repo = {
    find: async () => capabilities,
  };
  return new A2aCardService(access as A2aEmployeeAccessService, repo as never);
}

describe("a2a-card.service · 组织级发现卡", () => {
  it("给出协议版本、端点、认证方案、状态词表与错误语义", () => {
    const card = buildService({}).discoveryCard();
    expect(card.protocolVersion).toBe("1");
    expect(card.supportedProtocolVersions).toContain("1");
    expect(card.endpoints.createTask).toBe("/api/a2a/tasks");
    expect(card.endpoints.getTask).toContain("{taskId}");
    expect(card.states).toContain("escalated");
    expect(card.eventEnvelopeVersion).toBe(1);
    expect(JSON.stringify(card.authSchemes)).toContain(A2A_WORDS.create);
  });

  it("诚实声明未实现的投递方式（webhook=false + 原因）", () => {
    const card = buildService({}).discoveryCard();
    expect(card.delivery.polling).toBe(true);
    expect(card.delivery.webhook).toBe(false);
    expect(String(card.delivery.webhookReason)).toContain("轮询");
    expect(card.delivery.streaming).toBe(false);
  });

  it("错误语义表带 retryable，且只有依赖不可用可重试", () => {
    const card = buildService({}).discoveryCard();
    expect(card.errors.DEPENDENCY_UNAVAILABLE).toEqual({
      status: 503,
      retryable: true,
    });
    expect(card.errors.EMPLOYEE_GRANT_MISSING).toEqual({
      status: 403,
      retryable: false,
    });
    expect(card.errors.A2A_IDEMPOTENCY_CONFLICT).toEqual({
      status: 409,
      retryable: false,
    });
  });

  it("不泄漏内部实现：不含内部路由前缀、员工 id 或工具名词", () => {
    const text = JSON.stringify(buildService({}).discoveryCard());
    expect(text).not.toContain("employee-desk");
    expect(text).not.toContain("orchestration");
    expect(text).not.toContain("tool");
    expect(text).not.toContain('employeeId":');
    // 端点只应出现对外承诺的这几条
    const card = buildService({}).discoveryCard();
    expect(Object.keys(card.endpoints).sort()).toEqual([
      "agentCard",
      "cancelTask",
      "createTask",
      "discovery",
      "getTask",
    ]);
  });
});

describe("a2a-card.service · 员工能力卡", () => {
  it("能力只列 E ∩ G，标签取 capability 表（缺行用 key 兜底）", async () => {
    const service = buildService(
      {
        // 只提供被读到的字段：员工/版本/授权实体是重型 TypeORM 类，
        // 卡片只读 name/title/personaPrompt/version/quota，故按需喂替身。
        requireAuthorized: (async () => ({
          employee: { id: "e-1", name: "小李", title: "对账专员" },
          version: { version: 3, personaPrompt: "负责\n日常对账" },
          grant: { quota: { dailyRuns: 5 } },
          effectiveCapabilities: ["browser", "filesystem"],
        })) as unknown as A2aEmployeeAccessService["requireAuthorized"],
      },
      [{ key: "browser", label: "浏览器" }],
    );
    const card = await service.employeeCard("e-1", 9);
    expect(card.capabilities).toEqual([
      { key: "browser", label: "浏览器" },
      { key: "filesystem", label: "filesystem" },
    ]);
    expect(card.limits.dailyRuns).toBe(5);
    expect(card.limits.monthlyRuns).toBeNull();
    expect(card.version).toBe(3);
  });

  it("无授权 ⇒ 直接透出 403 EMPLOYEE_GRANT_MISSING（同码不泄露差异）", async () => {
    const service = buildService({
      requireAuthorized: async () => {
        throw new AppError("EMPLOYEE_GRANT_MISSING", { employeeId: "e-1" });
      },
    });
    await expect(service.employeeCard("e-1", 9)).rejects.toMatchObject({
      errorCode: "EMPLOYEE_GRANT_MISSING",
    });
  });
});

describe("summarizeDescription", () => {
  it("压平换行并在超长时截断", () => {
    expect(summarizeDescription("a\nb   c")).toBe("a b c");
    expect(summarizeDescription(null)).toBeNull();
    expect(summarizeDescription("   ")).toBeNull();
    const long = summarizeDescription("x".repeat(500));
    expect(long?.length).toBe(401);
    expect(long?.endsWith("…")).toBe(true);
  });
});
