/**
 * R34-N3：CLI 错误/配置出口的凭据与控制字符清洗。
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
