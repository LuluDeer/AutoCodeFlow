/**
 * R34-N3 / R35 N3：CLI 错误/配置出口的凭据与控制字符清洗。
 *
 * 冻结的复现（修复前全红）：
 *  - `formatApiError` 的网络分支把 `ACF_API_URL` 原样拼进文案 →
 *    `http://alice:s3cret@host/api` 的 `s3cret` 进 stderr；
 *  - 后端 message 的 ANSI CSI/OSC 与换行原样透传 → 终端转义 / 伪造错误行；
 *  - `config show`（人读与 `--json`）原样打印带 userinfo 的 apiUrl。
 *
 * 这两条与 mcp-server 既有 `redactUrlUserInfo` + `sanitizeErrorText` 同语义，
 * 但本包是独立发布的 ESM 包，不能跨包导入，故在本包内联并在本文件钉住行为。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  CIRCULAR,
  DEPTH_LIMIT,
  MAX_DEPTH,
  REDACTED,
  UNSERIALIZABLE,
  redactErrorDetail,
} from "../redact.js";

const SECRET = "s3cret";
const API_URL = `http://alice:${SECRET}@admin.internal:3105/api`;
const REDACTED_API_URL = "http://[redacted]@admin.internal:3105/api";

const ENV_KEYS = [
  "ACF_CONFIG_DIR",
  "ACF_API_URL",
  "ACF_API_KEY",
  "ACF_TOKEN",
  "ACF_REFRESH_TOKEN",
];

let configDir: string;

beforeEach(() => {
  // 真实 config 模块会初始化 conf store；指向临时目录，绝不碰开发者 ~/.config。
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), "acf-cli-redact-"));
  vi.resetModules();
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.ACF_CONFIG_DIR = configDir;
  process.env.ACF_API_URL = API_URL;
});

afterEach(() => {
  fs.rmSync(configDir, { recursive: true, force: true });
  for (const key of ENV_KEYS) delete process.env[key];
  vi.restoreAllMocks();
  vi.resetModules();
});

/** 与 axios 的真实形状足够像：`axios.isAxiosError` 只认 `isAxiosError: true`。 */
function axiosError(
  status: number | undefined,
  message: string,
  cause?: string,
): Record<string, unknown> {
  return {
    isAxiosError: true,
    message: cause ?? "Request failed",
    response: status === undefined ? undefined : { status, data: { message } },
  };
}

describe("formatApiError：URL userinfo 与终端控制字符（R34-N3）", () => {
  it("network 分支回显的 API URL 中口令被打码，host/port/path 保留", async () => {
    const { formatApiError } = await import("../client.js");
    const out = formatApiError(
      axiosError(undefined, "", "connect ECONNREFUSED 10.0.0.1:3105"),
    );

    expect(out).toContain("Network error: connect ECONNREFUSED");
    expect(out).toContain(REDACTED_API_URL);
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain("alice");
  });

  it("后端 message 的 CSI/OSC、换行与制表符被折叠为单行，URL 口令同时打码", async () => {
    const { formatApiError } = await import("../client.js");
    const message =
      "bad \u001b[31mRED\u001b[0m\nFORGED LINE\t" +
      "\u001b]0;terminal-title\u0007" +
      "https://bob:hunter2@git.example/repo.git";
    const out = formatApiError(axiosError(400, message));

    // 单行：没有 CSI/OSC 残留、没有换行/制表符/其他 C0/C1。
    expect(out).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
    expect(out).not.toContain("[31m");
    expect(out).not.toContain("terminal-title");
    // ESC 序列被替换为空格后再折叠，得到可读的单行文案。
    expect(out).toContain(
      "Bad request (400): bad RED FORGED LINE https://[redacted]@git.example/repo.git",
    );
    expect(out).not.toContain("hunter2");
  });

  it("非 axios 错误（本地 IO / 解析错误）同样清洗", async () => {
    const { formatApiError } = await import("../client.js");
    const out = formatApiError(
      new Error("local \u001b[31mfailure\u001b[0m\nsee http://u:p@h/x"),
    );

    expect(out).toBe("local failure see http://[redacted]@h/x");
  });

  it("超长后端 message 被截断到 2000 字符（错误面有界）", async () => {
    const { formatApiError } = await import("../client.js");
    const out = formatApiError(axiosError(500, "x".repeat(5000)));

    expect(out.length).toBeLessThanOrEqual(2000);
    expect(out.startsWith("API error (500): ")).toBe(true);
  });

  it("未知码 / 无码的既有文案除清洗外逐字不变", async () => {
    const { formatApiError } = await import("../client.js");
    expect(formatApiError(axiosError(404, "Task not found"))).toBe(
      "Not found (404): Task not found",
    );
    expect(formatApiError(axiosError(400, "bad payload"))).toBe(
      "Bad request (400): bad payload",
    );
  });
});

describe("redactUrlUserInfo：与 mcp-server 同语义的最小变换", () => {
  it("只打码 scheme://userinfo@，不误伤裸邮箱 / scp-like / 已打码形态", async () => {
    const { redactUrlUserInfo } = await import("../redact.js");

    expect(redactUrlUserInfo("mailto:a@b.com")).toBe("mailto:a@b.com");
    expect(redactUrlUserInfo("git@host:path/repo.git")).toBe(
      "git@host:path/repo.git",
    );
    expect(redactUrlUserInfo("contact user@example.com")).toBe(
      "contact user@example.com",
    );
    expect(redactUrlUserInfo(REDACTED_API_URL)).toBe(REDACTED_API_URL);
    expect(redactUrlUserInfo("http://%5Bredacted%5D@h/x")).toBe(
      "http://%5Bredacted%5D@h/x",
    );
    expect(redactUrlUserInfo("https://u:p@h/x")).toBe(
      "https://[redacted]@h/x",
    );
  });
});

describe("acf config show：apiUrl 人读与 --json 都不带 userinfo 口令（R34-N3）", () => {
  function captureConfigShow(show: (opts?: { json?: boolean }) => void, json: boolean) {
    const lines: string[] = [];
    const spy = vi
      .spyOn(console, "log")
      .mockImplementation((...args: unknown[]) => {
        lines.push(args.map((arg) => String(arg)).join(" "));
      });
    try {
      show(json ? { json: true } : {});
    } finally {
      spy.mockRestore();
    }
    return lines;
  }

  it("人读输出：口令不出现，host/port/path 保留", async () => {
    const { showConfig } = await import("../config.js");
    const lines = captureConfigShow(showConfig, false);
    const text = lines.join("\n");

    expect(text).toContain(REDACTED_API_URL);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("alice");
    // 其余凭据面仍按既有 [set]/[not set] 口径，不因脱敏回归。
    expect(text).toContain("API Key : [not set]");
    expect(text).toContain("Token   : [not set]");
  });

  it("--json 输出：一行可 parse 的 JSON，apiUrl 已脱敏", async () => {
    const { showConfig } = await import("../config.js");
    const lines = captureConfigShow(showConfig, true);

    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(SECRET);
    const parsed = JSON.parse(lines[0]) as { apiUrl: string };
    expect(parsed.apiUrl).toBe(REDACTED_API_URL);
  });
});

describe("--json 错误体：保留 message 原文形态，但凭据不落盘（R34-N3）", () => {
  it("JSON.stringify 后无原始 ESC/换行；URL userinfo 已打码", async () => {
    const { apiErrorToJson } = await import("../ui.js");
    const e = axiosError(
      400,
      "boom\n\u001b[31mRED https://alice:s3cret@git.example/repo",
    );
    const line = JSON.stringify(apiErrorToJson("scope", e));

    // 写出去的是**一行**：控制字符只以 \n / \u001b 的转义形态存在，不会
    // 在终端上执行 CSI/OSC，也不会把 stderr 拆成多行。
    expect(line).not.toContain("\n");
    expect(line).not.toContain("\u001b");
    expect(line).not.toContain(SECRET);

    const payload = JSON.parse(line) as { message: string };
    // 产品裁定：--json 的 message 保留后端原文形态（换行/ANSI 作为数据存在，
    // 由 JSON 转义保证线上安全），只额外做 URL userinfo 打码。
    expect(payload.message).toContain("boom\n");
    expect(payload.message).toContain("\u001b[31m");
    expect(payload.message).toContain(
      "https://[redacted]@git.example/repo",
    );
  });
});

describe("redactErrorDetail：错误详情深度脱敏（R35 N3）", () => {
  it("嵌套 params：URL userinfo 与 headers/query/数组里的敏感键脱敏，正常字段逐字保留", () => {
    const input = {
      taskId: "t-1",
      name: "nightly-report",
      count: 3,
      status: "active",
      limit: 20,
      message: "job finished normally",
      docsUrl: "https://docs.example.com/guide?tab=1#intro",
      url: "https://u:p@h/x",
      headers: {
        Authorization: "Bearer eyJ.raw.jwt",
        cookie: "sid=raw-cookie",
        "X-API-Key": "raw-api-key",
        "X-Request-Id": "req-123",
      },
      query: {
        token: "raw-token",
        page: 2,
        nested: { password: "raw-password", safe: "kept" },
      },
      list: [{ secret: "raw-secret", name: "first" }, "https://a:b@h"],
    };

    const out = redactErrorDetail(input);
    expect(out).toEqual({
      taskId: "t-1",
      name: "nightly-report",
      count: 3,
      status: "active",
      limit: 20,
      message: "job finished normally",
      docsUrl: "https://docs.example.com/guide?tab=1#intro",
      url: "https://[redacted]@h/x",
      headers: {
        Authorization: REDACTED,
        cookie: REDACTED,
        "X-API-Key": REDACTED,
        "X-Request-Id": "req-123",
      },
      query: {
        token: REDACTED,
        page: 2,
        nested: { password: REDACTED, safe: "kept" },
      },
      list: [{ secret: REDACTED, name: "first" }, "https://[redacted]@h"],
    });

    const text = JSON.stringify(out);
    for (const raw of [
      "Bearer eyJ.raw.jwt",
      "sid=raw-cookie",
      "raw-api-key",
      "raw-token",
      "raw-password",
      "raw-secret",
      "u:p@h",
      "a:b@h",
    ]) {
      expect(text, raw).not.toContain(raw);
    }
  });

  it("敏感键名变体：大小写/下划线/连字符/空格都命中（含 cookie 与各类凭据词干）", () => {
    const sensitiveKeys = [
      "authorization",
      "Authorization",
      "AUTHORIZATION",
      "authorization_header",
      "cookie",
      "Cookie",
      "COOKIE",
      "set-cookie",
      "Set-Cookie",
      "password",
      "Password",
      "passwd",
      "PASSWORD_HASH",
      "secret",
      "client_secret",
      "clientSecret",
      "webhookSecret",
      "privateKey",
      "PRIVATE_KEY",
      "token",
      "access_token",
      "access-token",
      "accessToken",
      "Access Token",
      "refresh_token",
      "refreshToken",
      "Refresh Token",
      "apiKey",
      "api_key",
      "API_KEY",
      "API Key",
      "X-API-Key",
      "X API Key",
      "x_api_key",
      "client secret",
      "private key",
      "Set Cookie",
      "credential",
      "credentials",
      "passwordInput",
      "apiKeyInput",
      "tokenInput",
      "secretInput",
      "secretCount",
    ];

    for (const key of sensitiveKeys) {
      const out = redactErrorDetail({ [key]: "RAW_LEAK_VALUE" }) as Record<
        string,
        unknown
      >;
      expect(out[key], key).toBe(REDACTED);
      expect(JSON.stringify(out), key).not.toContain("RAW_LEAK_VALUE");
    }
  });

  it("正常字段与 token/secret 元信息例外逐字保留", () => {
    const input = {
      taskId: "t-1",
      name: "nightly",
      count: 3,
      status: "active",
      limit: 20,
      message: "ok",
      pageSize: 20,
      total: 5,
      maxTokens: 4000,
      totalTokensIn: 9,
      totalTokensOut: 3,
      inputTokens: 100,
      outputTokens: 50,
      promptTokens: 10,
      completionTokens: 20,
      tokenCount: 2,
      tokensUsed: 4,
      tokensBefore: 5,
      tokensAfter: 1,
      tokenLimit: 100,
      tokenType: "access",
      tokenName: "primary",
      tokenRotationEpoch: 3,
      secretName: "webhook",
      secretType: "hmac",
      secretLabel: "primary",
      secretKind: "static",
    };

    const out = redactErrorDetail(input);
    expect(out).toEqual(input);
    expect(out).not.toBe(input);
  });

  it("数组嵌套、循环引用与共享引用：环 → [circular]，共享非环引用正常展开", () => {
    const selfObject: Record<string, unknown> = {
      id: "a",
      token: "RAW_OBJ_SECRET",
    };
    selfObject.self = selfObject;
    const outObject = redactErrorDetail(selfObject);
    expect(outObject).toEqual({ id: "a", token: REDACTED, self: CIRCULAR });
    expect(JSON.stringify(outObject)).not.toContain("RAW_OBJ_SECRET");

    const selfArray: unknown[] = ["https://u:p@h/x"];
    selfArray.push(selfArray);
    expect(redactErrorDetail(selfArray)).toEqual([
      "https://[redacted]@h/x",
      CIRCULAR,
    ]);

    const shared = { name: "same", secret: "RAW_SHARED_SECRET" };
    const outShared = redactErrorDetail({ first: shared, second: shared });
    expect(outShared).toEqual({
      first: { name: "same", secret: REDACTED },
      second: { name: "same", secret: REDACTED },
    });
    expect(JSON.stringify(outShared)).not.toContain("RAW_SHARED_SECRET");
  });

  it("深度上限：depth > 12 整枝 [depth-limit]；12 层边界仍按规则脱敏", () => {
    function nest(levels: number, leaf: unknown): unknown {
      let node = leaf;
      for (let i = 0; i < levels; i += 1) node = { child: node };
      return node;
    }

    const over = redactErrorDetail(
      nest(MAX_DEPTH + 1, { token: "RAW_DEEP_SECRET", note: "RAW_DEEP_NOTE" }),
    );
    const overText = JSON.stringify(over);
    expect(overText).not.toContain("RAW_DEEP_SECRET");
    expect(overText).not.toContain("RAW_DEEP_NOTE");
    expect(overText).toContain(DEPTH_LIMIT);
    let cursor: any = over;
    for (let i = 0; i < MAX_DEPTH + 1; i += 1) cursor = cursor.child;
    expect(cursor).toBe(DEPTH_LIMIT);

    const boundary = redactErrorDetail(
      nest(MAX_DEPTH, { token: "RAW_BOUNDARY_SECRET" }),
    );
    const boundaryText = JSON.stringify(boundary);
    expect(boundaryText).not.toContain("RAW_BOUNDARY_SECRET");
    expect(boundaryText).not.toContain(DEPTH_LIMIT);
    expect(boundaryText).toContain(REDACTED);

    expect(redactErrorDetail(nest(MAX_DEPTH, "https://u:p@h/x"))).toEqual(
      nest(MAX_DEPTH, "https://[redacted]@h/x"),
    );
    expect(
      JSON.stringify(redactErrorDetail(nest(MAX_DEPTH + 1, "https://u:p@h/x"))),
    ).toContain(DEPTH_LIMIT);
  });

  it("不修改原对象/数组，返回全新结构", () => {
    const input = {
      taskId: "t-1",
      url: "https://u:p@h/x",
      headers: { Authorization: "Bearer RAW_AUTH" },
      list: [{ secret: "RAW_LIST_SECRET" }, "https://a:b@h"],
    };
    const snapshot = JSON.stringify(input);
    const out = redactErrorDetail(input) as {
      url: string;
      headers: { Authorization: string };
      list: [{ secret: string }, string];
    };

    expect(out).not.toBe(input);
    expect(out.headers).not.toBe(input.headers);
    expect(out.list).not.toBe(input.list);
    expect(out.list[0]).not.toBe(input.list[0]);
    expect(out.url).toBe("https://[redacted]@h/x");
    expect(out.headers.Authorization).toBe(REDACTED);
    expect(out.list[0].secret).toBe(REDACTED);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(input.headers.Authorization).toBe("Bearer RAW_AUTH");
    expect(input.list[1]).toBe("https://a:b@h");
  });

  it("非 plain object（Date/Error/Buffer/函数）保守折叠为 [unserializable]，不崩不漏", () => {
    const input = {
      at: new Date("2026-12-22T00:00:00Z"),
      error: new Error("see https://u:p@h/x"),
      buffer: Buffer.from("RAW_BUFFER_SECRET"),
      fn: () => "RAW_FN_SECRET",
    };

    const out = redactErrorDetail(input);
    expect(out).toEqual({
      at: UNSERIALIZABLE,
      error: UNSERIALIZABLE,
      buffer: UNSERIALIZABLE,
      fn: UNSERIALIZABLE,
    });
    const text = JSON.stringify(out);
    expect(text).not.toContain("RAW_BUFFER_SECRET");
    expect(text).not.toContain("RAW_FN_SECRET");
    expect(text).not.toContain("u:p@h");
    expect(redactErrorDetail(new Date(0))).toBe(UNSERIALIZABLE);
    expect(redactErrorDetail(Buffer.from("x"))).toBe(UNSERIALIZABLE);
  });

  it("apiErrorToJson：response.data.params 深度脱敏；一行 JSON 无 secret，message 仍按 R34 口径", async () => {
    const { apiErrorToJson } = await import("../ui.js");
    const e = {
      isAxiosError: true,
      message: "Request failed with status code 400",
      response: {
        status: 400,
        data: {
          code: 400,
          errorCode: "TASK_VALIDATION_FAILED",
          message:
            "bad https://alice:s3cret@git.example/repo\n\u001b[31mRED",
          params: {
            taskId: "t-1",
            name: "nightly",
            count: 2,
            url: "https://u:p@h/x",
            headers: {
              Authorization: "Bearer RAW_HEADER",
              Cookie: "sid=RAW_COOKIE",
              "X-API-Key": "RAW_KEY",
            },
            query: {
              token: "RAW_TOKEN",
              page: 2,
              nested: { password: "RAW_PASSWORD" },
            },
            list: [{ secret: "RAW_SECRET" }, "https://a:b@h"],
          },
        },
      },
    };

    const payload = apiErrorToJson("scope", e);
    const line = JSON.stringify(payload);
    expect(line).not.toContain("\n");
    expect(line).not.toContain("\u001b");
    for (const raw of [
      "s3cret",
      "RAW_HEADER",
      "RAW_COOKIE",
      "RAW_KEY",
      "RAW_TOKEN",
      "RAW_PASSWORD",
      "RAW_SECRET",
      "u:p@h",
      "a:b@h",
    ]) {
      expect(line, raw).not.toContain(raw);
    }
    expect(payload).toMatchObject({
      ok: false,
      scope: "scope",
      code: 400,
      errorCode: "TASK_VALIDATION_FAILED",
    });
    expect(payload.params).toEqual({
      taskId: "t-1",
      name: "nightly",
      count: 2,
      url: "https://[redacted]@h/x",
      headers: {
        Authorization: REDACTED,
        Cookie: REDACTED,
        "X-API-Key": REDACTED,
      },
      query: {
        token: REDACTED,
        page: 2,
        nested: { password: REDACTED },
      },
      list: [{ secret: REDACTED }, "https://[redacted]@h"],
    });
    const parsed = JSON.parse(line) as { message: string; params: unknown };
    expect(parsed.params).toEqual(payload.params);
    expect(parsed.message).toContain(
      "bad https://[redacted]@git.example/repo\n",
    );
    expect(parsed.message).toContain("\u001b[31m");
    expect(e.response.data.params.headers.Authorization).toBe("Bearer RAW_HEADER");
    expect(payload.params).not.toBe(e.response.data.params);
  });

  it("apiErrorToJson：SDK 标记错误（无 response）的 err.params 同样深度脱敏", async () => {
    const { apiErrorToJson } = await import("../ui.js");
    const e = Object.assign(new Error("bad https://u:p@h/x"), {
      errorCode: "TASK_NOT_FOUND",
      params: {
        taskId: "t-1",
        query: { access_token: "RAW_TOKEN" },
        list: ["https://a:b@h"],
      },
    });

    const payload = apiErrorToJson("scope", e);
    expect(payload.errorCode).toBe("TASK_NOT_FOUND");
    expect(payload.params).toEqual({
      taskId: "t-1",
      query: { access_token: REDACTED },
      list: ["https://[redacted]@h"],
    });
    expect(JSON.stringify(payload)).not.toContain("RAW_TOKEN");
  });

  it("人读 formatApiError 只取 message：response.data.params 的嵌套凭据不进入人读错误行", async () => {
    const { formatApiError } = await import("../client.js");
    const e = axiosError(400, "plain detail");
    const data = (e.response as { data: Record<string, unknown> }).data;
    data.errorCode = "TASK_NOT_FOUND";
    data.params = {
      taskId: "t-1",
      headers: { Authorization: "Bearer RAW_HUMAN_HEADER" },
      query: { token: "RAW_HUMAN_TOKEN" },
      nested: { password: "RAW_HUMAN_PASSWORD" },
    };

    const out = formatApiError(e);
    expect(out).toContain("plain detail");
    for (const raw of [
      "RAW_HUMAN_HEADER",
      "RAW_HUMAN_TOKEN",
      "RAW_HUMAN_PASSWORD",
    ]) {
      expect(out, raw).not.toContain(raw);
    }
  });
});

// ── R36 S1：非敏感键 / message 里的裸 Bearer 与 JWT ─────────────────────────

const RAW_BEARER = "RAW_BEARER_TOKEN_123";
const RAW_JWT =
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMyIsInJvbGUiOiJhZG1pbiJ9.c2lnbmF0dXJlLXJhdy1zZWNyZXQ";

describe("R36 S1：错误文本里的裸 Bearer / JWT 打码", () => {
  it("裸 Bearer：大小写不敏感、保留原前缀、token → [redacted]，已打码/占位形态幂等", async () => {
    const { redactCredentialText, redactUrlUserInfo } = await import(
      "../redact.js"
    );

    expect(
      redactCredentialText(`upstream said Bearer ${RAW_BEARER} rejected`),
    ).toBe("upstream said Bearer [redacted] rejected");
    expect(redactCredentialText(`bearer ${RAW_BEARER}`)).toBe(
      "bearer [redacted]",
    );
    expect(redactCredentialText(`BEARER   ${RAW_BEARER}`)).toBe(
      "BEARER   [redacted]",
    );
    expect(redactCredentialText("Authorization: bearer abc.def-123_~+/==")).toBe(
      "Authorization: bearer [redacted]",
    );
    expect(redactCredentialText("Bearer [redacted]")).toBe(
      "Bearer [redacted]",
    );
    expect(redactCredentialText("Bearer <token>")).toBe("Bearer <token>");
    // 兼容入口（formatApiError 仍经由它）同样获得文本凭据打码。
    expect(redactUrlUserInfo(`Bearer ${RAW_BEARER}`)).toBe(
      "Bearer [redacted]",
    );
  });

  it("裸 JWT：三段 base64url 且 header/payload 以 eyJ 开头 → [redacted]；普通长词/版本号/路径不变", async () => {
    const { redactCredentialText } = await import("../redact.js");

    expect(redactCredentialText(`token=${RAW_JWT} end`)).toBe(
      "token=[redacted] end",
    );
    expect(redactCredentialText(`(${RAW_JWT})`)).toBe("([redacted])");
    expect(
      redactCredentialText("eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0."),
    ).toBe("[redacted]");
    expect(redactCredentialText(`Bearer ${RAW_JWT}`)).toBe(
      "Bearer [redacted]",
    );
    for (const safe of [
      "averylongordinarywordwithoutspaces",
      "version 1.2.3+456",
      "/usr/local/bin/node",
      "src/main/runtime-downloader.ts",
      "abc.def.ghi",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0", // 只有两段
      "prefixeyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig", // 非 base64url 边界
    ]) {
      expect(redactCredentialText(safe), safe).toBe(safe);
    }
    expect(redactCredentialText("Bearer [redacted] / [redacted]")).toBe(
      "Bearer [redacted] / [redacted]",
    );
  });

  it("redactErrorDetail：message / 非敏感键字符串 / 数组 / 深层嵌套都打码，不修改入参", async () => {
    const { redactErrorDetail } = await import("../redact.js");
    const input = {
      message: `upstream rejected Bearer ${RAW_BEARER} and ${RAW_JWT}`,
      params: {
        note: `retry with bearer ${RAW_BEARER}`,
        items: [
          RAW_JWT,
          {
            detail: `jwt=${RAW_JWT}`,
            normal: "v1.2.3 /usr/local/bin/node",
          },
        ],
        taskId: "t-1",
        count: 2,
      },
      list: [`Bearer ${RAW_BEARER}`],
    };
    const snapshot = JSON.stringify(input);
    const out = redactErrorDetail(input) as {
      message: string;
      params: {
        note: string;
        items: [string, { detail: string; normal: string }];
        taskId: string;
        count: number;
      };
      list: string[];
    };

    expect(out.message).toBe("upstream rejected Bearer [redacted] and [redacted]");
    expect(out.params.note).toBe("retry with bearer [redacted]");
    expect(out.params.items[0]).toBe(REDACTED);
    expect(out.params.items[1].detail).toBe("jwt=[redacted]");
    expect(out.params.items[1].normal).toBe("v1.2.3 /usr/local/bin/node");
    expect(out.params.taskId).toBe("t-1");
    expect(out.params.count).toBe(2);
    expect(out.list).toEqual(["Bearer [redacted]"]);

    const text = JSON.stringify(out);
    expect(text).not.toContain(RAW_BEARER);
    expect(text).not.toContain(RAW_JWT);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(input.params.note).toContain(RAW_BEARER);
    expect(out).not.toBe(input);
  });

  it("formatApiError 人读：后端 message / 本地 Error 的裸 Bearer 与 JWT 都打码，仍为单行", async () => {
    const { formatApiError } = await import("../client.js");
    const out = formatApiError(
      axiosError(
        401,
        `token rejected: bearer ${RAW_BEARER}; jwt ${RAW_JWT}\nnext line`,
      ),
    );
    expect(out).toContain(
      "Unauthorized (401): token rejected: bearer [redacted]; jwt [redacted] next line",
    );
    expect(out).not.toContain(RAW_BEARER);
    expect(out).not.toContain(RAW_JWT);
    expect(out).not.toMatch(/[\u0000-\u001f]/);

    const local = formatApiError(new Error(`local Bearer ${RAW_BEARER}`));
    expect(local).toBe("local Bearer [redacted]");
  });

  it("apiErrorToJson --json：message 与 params 叶子都打码；普通字段与 URL userinfo 语义保留", async () => {
    const { apiErrorToJson } = await import("../ui.js");
    const e = {
      isAxiosError: true,
      message: "Request failed with status code 401",
      response: {
        status: 401,
        data: {
          code: 401,
          errorCode: "UNAUTHORIZED",
          message: `Bearer ${RAW_BEARER} rejected; see https://u:p@h/x`,
          params: {
            note: `retry Bearer ${RAW_BEARER}`,
            list: [RAW_JWT, { detail: RAW_JWT }],
            docsUrl: "https://docs.example.com/guide?tab=1#intro",
            version: "1.2.3",
          },
        },
      },
    };

    const payload = apiErrorToJson("scope", e);
    const line = JSON.stringify(payload);
    expect(line).not.toContain(RAW_BEARER);
    expect(line).not.toContain(RAW_JWT);
    expect(line).not.toContain("u:p@h");
    expect(payload.message).toBe(
      "Bearer [redacted] rejected; see https://[redacted]@h/x",
    );
    expect(payload.params).toEqual({
      note: "retry Bearer [redacted]",
      list: [REDACTED, { detail: REDACTED }],
      docsUrl: "https://docs.example.com/guide?tab=1#intro",
      version: "1.2.3",
    });
    // 原始入参不被改写。
    expect(e.response.data.params.note).toContain(RAW_BEARER);
  });

  it("emitUsageError 人读：本地用法错误里的 Bearer/JWT 也打码，普通文案不变", async () => {
    const { emitUsageError } = await import("../ui.js");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((
      code?: number,
    ) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    try {
      expect(() =>
        emitUsageError(`bad payload: Bearer ${RAW_BEARER} ${RAW_JWT}`),
      ).toThrow(/process\.exit\(2\)/);
      const out = errSpy.mock.calls.map((c) => c.join(" ")).join("\n");
      expect(out).toContain("bad payload: Bearer [redacted] [redacted]");
      expect(out).not.toContain(RAW_BEARER);
      expect(out).not.toContain(RAW_JWT);
      expect(out).toContain("--help");
    } finally {
      errSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });

  it("BUG-PLAT-13：本平台 acf_ API Key 在文本/URL/错误详情/formatApiError/apiErrorToJson 均被脱敏，环境变量名与短串不受影响", async () => {
    const { redactCredentialText, redactUrlUserInfo, redactErrorDetail } =
      await import("../redact.js");
    const { formatApiError } = await import("../client.js");
    const { apiErrorToJson } = await import("../ui.js");

    const key1 = "acf_12345678";
    const key2 = "acf_live_a1b2c3d4.e5f6-7890";
    expect(redactCredentialText(`X-API-Key: ${key1}`)).toBe(
      "X-API-Key: [redacted]",
    );
    expect(
      redactUrlUserInfo(`https://hooks.example.com/ev?key=${key2}&ok=1`),
    ).toBe("https://hooks.example.com/ev?key=[redacted]&ok=1");
    expect(redactCredentialText("[redacted]")).toBe("[redacted]");

    // 大写环境变量名、长度不足 8、以及标识符中间拼接不被误伤
    for (const safe of [
      "ACF_API_KEY",
      "ACF_TOKEN",
      "ACF_API_URL",
      "acf_1234567",
      "my_acf_12345678",
    ]) {
      expect(redactCredentialText(safe), safe).toBe(safe);
    }

    const detail = redactErrorDetail({
      note: `failed with ${key2}`,
      list: [key1],
    });
    expect(detail).toEqual({ note: "failed with [redacted]", list: [REDACTED] });
    expect(JSON.stringify(detail)).not.toContain(key1);
    expect(JSON.stringify(detail)).not.toContain(key2);

    const formatted = formatApiError(axiosError(401, `bad key ${key2}`));
    expect(formatted).toContain("bad key [redacted]");
    expect(formatted).not.toContain(key2);

    const errJson = apiErrorToJson("scope", axiosError(401, `bad ${key1}`));
    expect(errJson.message).toBe("bad [redacted]");
  });
});

describe("BUG-PLAT-05：encodePathParam 路径段编码与空白/穿越拒止", () => {
  it("去首尾空白并 encodeURIComponent 路径穿越与 query/fragment 注入字符", async () => {
    const { encodePathParam } = await import("../args.js");
    expect(encodePathParam("  sess-123  ")).toBe("sess-123");
    expect(encodePathParam("../admin?force=1#frag")).toBe(
      "..%2Fadmin%3Fforce%3D1%23frag",
    );
    expect(encodePathParam("a/b c%20d")).toBe("a%2Fb%20c%2520d");
  });

  it("拒绝空白字符串与裸 . / ..（抛 UsageError → 退出码 2）", async () => {
    const { encodePathParam } = await import("../args.js");
    const { UsageError } = await import("../ui.js");
    for (const bad of ["", "   ", "\t\n", ".", "..", " .. "]) {
      expect(() => encodePathParam(bad, "taskId"), JSON.stringify(bad)).toThrow(
        UsageError,
      );
    }
  });
});
