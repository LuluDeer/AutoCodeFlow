import { ConfigService } from "@nestjs/config";

import { AgentBoundaryService } from "../../boundary/agent-boundary.service";
import { sanitizeArgs, sanitizeResult } from "../agent-sanitize.util";
import { ToolExecutorService } from "../tool-executor.service";
import { toolLedger } from "./tool-ledger.fixture";
import type { AgentSession } from "../../entities/agent-session.entity";

/**
 * 键名泄漏回归：模型可控的未知参数键名若是密钥形态，旧实现逐字写进落库 args。
 * 本文件同时钉住 R41 边界：模型可见回显仍保留原文，只有持久化副本改键名。
 */
const SECRET = "sk-live-abcdef1234567890";
const SECRET_2 = "sk-live-zzzzzzzzzzzzzzzz";
const GH_KEY = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
const JWT_KEY =
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
const HEX_KEY = "0123456789abcdef0123456789abcdef";
const DIGEST_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function harness() {
  const boundary = new AgentBoundaryService({
    get: () => undefined,
  } as unknown as ConfigService);
  const ledger = toolLedger();
  const sessions = {
    recordToolCall: jest.spyOn(ledger.service, "recordToolCall"),
    updateToolCallByToolCallId: jest.spyOn(
      ledger.service,
      "updateToolCallByToolCallId",
    ),
    settleToolCallByApprovalId: jest.spyOn(
      ledger.service,
      "settleToolCallByApprovalId",
    ),
    markWaiting: jest
      .spyOn(ledger.service, "markWaiting")
      .mockResolvedValue(undefined),
  };
  const svc = new ToolExecutorService(
    boundary,
    ledger.service,
    {
      invoke: jest.fn(async () => ({ data: { ok: true }, isError: false })),
    } as never,
    { approvalRequested: jest.fn(async () => undefined) } as never,
    {
      request: jest.fn(async (v: unknown) => v),
      buildKey: (s: string, t: string, a: Record<string, unknown> | null) =>
        `apr-${s}-${t}-${JSON.stringify(a ?? null)}`,
      findByKey: jest.fn(async () => null),
      findActiveSessionGrant: jest.fn(async () => null),
      consume: jest.fn(async () => true),
      explainConsumeFailure: jest.fn(async () => "not_granted"),
    } as never,
    {
      getBySlug: jest.fn(async () => ({ id: "sop-1" })),
      getClarificationScopeInfo: jest.fn(async () => null),
    } as never,
  );
  return { svc, sessions };
}

const chatSession = () =>
  ({
    id: "s-1",
    kind: "chat",
    scopeJson: { unrestricted: true },
  }) as unknown as AgentSession;

const call = (name: string, args: Record<string, unknown>) => ({
  id: "call-1",
  function: { name, arguments: JSON.stringify(args) },
});

const hasOwn = (obj: object, key: string) =>
  Object.prototype.hasOwnProperty.call(obj, key);

describe("agent-sanitize · 对象键名脱敏（持久化副本）", () => {
  it("密钥形态键名被打码；中性键与凭据词键名逐字保留", () => {
    const input: Record<string, unknown> = {
      slug: "leaky-sop",
      apiKey: SECRET,
      token: "token-value",
      password: "pw-value",
      publicKey: "pub-value",
      approvalKey: "apr-value",
      AUTOFLOW_TOKEN: "env-value",
      [SECRET]: 1,
      [GH_KEY]: 2,
      [JWT_KEY]: 3,
      [HEX_KEY]: 4,
      nested: {
        [SECRET]: { slug: "deep", apiKey: "nested-secret" },
        slug: "nested",
      },
      list: [{ [SECRET]: 5, slug: "list" }],
    };

    const out = sanitizeArgs(input) as Record<string, unknown>;

    // 回归锚：普通中性键原样；SECRET_KEYS_RE 命中键保留键名、只剥值。
    for (const key of [
      "slug",
      "apiKey",
      "token",
      "password",
      "publicKey",
      "approvalKey",
      "AUTOFLOW_TOKEN",
      "nested",
      "list",
    ]) {
      expect(hasOwn(out, key)).toBe(true);
    }
    expect(out.slug).toBe("leaky-sop");
    expect(out.apiKey).toBe("[REDACTED]");
    expect(out.token).toBe("[REDACTED]");
    expect(out.password).toBe("[REDACTED]");
    expect(out.AUTOFLOW_TOKEN).toBe("[REDACTED]");
    expect(out.publicKey).toBe("pub-value");
    expect(out.approvalKey).toBe("apr-value");

    // 双向：真实凭据形态的键名不得逐字出现在输出里（含嵌套与数组）。
    for (const key of [SECRET, GH_KEY, JWT_KEY, HEX_KEY]) {
      expect(hasOwn(out, key)).toBe(false);
    }
    expect(Object.keys(out).some((key) => key.includes("[REDACTED"))).toBe(
      true,
    );
    const nested = out.nested as Record<string, unknown>;
    expect(hasOwn(nested, SECRET)).toBe(false);
    expect(nested.slug).toBe("nested");
    const nestedSecret = nested["[REDACTED]"] as Record<string, unknown>;
    expect(nestedSecret.slug).toBe("deep");
    expect(nestedSecret.apiKey).toBe("[REDACTED]");
    const list = out.list as Record<string, unknown>[];
    expect(hasOwn(list[0], SECRET)).toBe(false);
    expect(list[0].slug).toBe("list");

    // 纯函数不得就地改写调用方持有、还要回显给模型的原始 args。
    expect(hasOwn(input, SECRET)).toBe(true);
  });

  it("preserveDigests 语义不变：结果侧保留 digest 键名，args 侧仍打码", () => {
    const argsOut = sanitizeArgs({ [DIGEST_KEY]: "v" }) as Record<
      string,
      unknown
    >;
    expect(hasOwn(argsOut, DIGEST_KEY)).toBe(false);

    const resultOut = sanitizeResult({ [DIGEST_KEY]: "v" }) as Record<
      string,
      unknown
    >;
    expect(hasOwn(resultOut, DIGEST_KEY)).toBe(true);
    expect(resultOut[DIGEST_KEY]).toBe("v");
  });

  it("不同密钥键收敛到同一占位符时，后者确定性覆盖且不抛错", () => {
    const out = sanitizeArgs({
      [SECRET]: "first",
      [SECRET_2]: "second",
    }) as Record<string, unknown>;

    expect(Object.keys(out).filter((key) => key === "[REDACTED]")).toHaveLength(
      1,
    );
    expect(out["[REDACTED]"]).toBe("second");
  });
});

describe("ToolExecutorService · DENY 落库键名脱敏（R41 回显保留）", () => {
  it("未知参数键名带密钥 ⇒ 落库 args 无原文，模型 content 仍有原文", async () => {
    const h = harness();
    const out = await h.svc.execute(
      chatSession(),
      call("sop_get", { slug: "leaky-sop", [SECRET]: 1 }),
      null,
    );

    const row = h.sessions.recordToolCall.mock.calls[0][0] as {
      status?: string;
      args?: Record<string, unknown> | null;
      errorMessage?: string | null;
    };
    expect(row.status).toBe("denied");

    const storedArgs = row.args ?? {};
    const storedJson = JSON.stringify(storedArgs);
    expect(storedJson).not.toContain(SECRET);
    expect(
      Object.keys(storedArgs).some((key) => key.includes("REDACTED")),
    ).toBe(true);
    expect(hasOwn(storedArgs, "slug")).toBe(true);
    expect(storedArgs.slug).toBe("leaky-sop");
    expect(String(row.errorMessage ?? "")).not.toContain(SECRET);

    // R41：模型可见面按原文回显，不被持久化副本的键名脱敏误伤。
    expect(out.content).toContain(SECRET);
    expect(out.content).toContain("未知参数");
  });
});
