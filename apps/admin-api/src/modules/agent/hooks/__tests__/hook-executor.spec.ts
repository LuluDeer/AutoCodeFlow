/**
 * Wave 45（W45-4）· 安全加固版 Hook 执行器单测。
 *
 * 覆盖：
 *  1. Webhook SSRF 防护（云元数据段、loopback、未授权私网 IP、非 http 协议、含凭据 URL）；
 *  2. Webhook 禁止 3xx 重定向、32KB 响应体硬上限、超时转 HookTimeoutError；
 *  3. Webhook 出站 HMAC-SHA256 `X-ACF-Hook-Signature: sha256=...` 签名且不泄露 secret 到正文；
 *  4. Command 默认关闭（需 AGENT_HOOKS_ALLOW_COMMAND=true）、白名单目录校验、禁止全部 shell 元字符、
 *     阻断路径遍历与符号链接逃逸；
 *  5. Command 真实子进程验证：`shell: false`、清空全部继承环境变量仅保留最小安全 PATH、stdin JSON、
 *     stdout 32KB 上限与超时强杀。
 */
import {
  chmodSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import type { AxiosRequestConfig } from "axios";

import {
  HOOK_ALLOW_COMMAND_ENV,
  HOOK_COMMAND_DIR_ENV,
  HOOK_COMMAND_SAFE_PATH,
  HOOK_SIGNATURE_HEADER,
  HOOK_WEBHOOK_MAX_RESPONSE_BYTES,
  HOOK_WEBHOOK_SECRET_ENV,
  HookSecurityError,
  HookTimeoutError,
  assertNoShellMetacharacters,
  createHardenedHookExecutor,
  signHookWebhookPayload,
  verifyHookWebhookSignature,
} from "../hook-executor";

describe("hook-executor · Webhook 安全加固", () => {
  it("强制走 SSRF 防护：阻断云元数据 IP、回环地址、未授权私网、非 HTTP 协议与含凭据 URL", async () => {
    const httpRequest = jest.fn();
    const executor = createHardenedHookExecutor({
      readEnv: () => undefined,
      httpRequest,
    });

    const blockedUrls = [
      "http://169.254.169.254/latest/meta-data/",
      "http://169.254.170.2/v2/credentials",
      "http://127.0.0.1:8080/hook",
      "http://localhost:3000/hook",
      "http://10.0.0.12/internal",
      "http://192.168.1.10/internal",
      "file:///etc/passwd",
      "ftp://example.com/hook",
      "https://admin:secret@93.184.216.34/hook",
    ];

    for (const url of blockedUrls) {
      await expect(
        executor.run(
          url,
          { handlerType: "webhook", event: "PreToolUse", toolName: "Bash" },
          2000,
        ),
      ).rejects.toThrow();
    }
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it("配置 secret 时附带 X-ACF-Hook-Signature: sha256=... 且绝不把 secret 写入正文", async () => {
    let capturedCfg: AxiosRequestConfig | undefined;
    const executor = createHardenedHookExecutor({
      readEnv: (name) =>
        name === HOOK_WEBHOOK_SECRET_ENV ? "env-hook-secret" : undefined,
      assertAndPin: async (rawUrl) => ({
        url: new URL(rawUrl),
        pinnedIp: "93.184.216.34",
        pinned: true,
      }),
      httpRequest: async (cfg) => {
        capturedCfg = cfg;
        return {
          status: 200,
          data: Buffer.from(JSON.stringify({ decision: "ask" }), "utf8"),
        };
      },
    });

    const out = await executor.run(
      "https://hooks.example.com/pre-tool",
      {
        handlerType: "webhook",
        event: "PreToolUse",
        hookId: "hook-1",
        toolName: "run_task",
        input: { taskId: "t-1" },
        webhookSecret: "ctx-override-secret",
      },
      3000,
    );

    expect(out).toBe('{"decision":"ask"}');
    expect(capturedCfg).toBeDefined();
    expect(capturedCfg?.maxRedirects).toBe(0);
    expect(capturedCfg?.maxContentLength).toBe(HOOK_WEBHOOK_MAX_RESPONSE_BYTES);
    expect(capturedCfg?.httpsAgent).toBeDefined();

    const body = String(capturedCfg?.data ?? "");
    expect(body).not.toContain("ctx-override-secret");
    expect(body).not.toContain("env-hook-secret");

    const headers = (capturedCfg?.headers ?? {}) as Record<string, string>;
    const sig = headers[HOOK_SIGNATURE_HEADER];
    expect(sig).toBe(signHookWebhookPayload(body, "ctx-override-secret"));
    expect(verifyHookWebhookSignature(body, "ctx-override-secret", sig)).toBe(
      true,
    );
    expect(verifyHookWebhookSignature(body, "wrong-secret", sig)).toBe(false);
    expect(
      verifyHookWebhookSignature(`${body} `, "ctx-override-secret", sig),
    ).toBe(false);
  });

  it("未配置 secret 时不发送签名头；禁止 3xx 重定向", async () => {
    let capturedHeaders: Record<string, string> = {};
    const executor = createHardenedHookExecutor({
      readEnv: () => undefined,
      assertAndPin: async (rawUrl) => ({
        url: new URL(rawUrl),
        pinnedIp: "93.184.216.34",
        pinned: false,
      }),
      httpRequest: async (cfg) => {
        capturedHeaders = (cfg.headers ?? {}) as Record<string, string>;
        return { status: 302, data: Buffer.alloc(0) };
      },
    });

    await expect(
      executor.run(
        "https://93.184.216.34/redirect",
        { handlerType: "webhook", event: "PreToolUse" },
        2000,
      ),
    ).rejects.toMatchObject({
      name: "HookSecurityError",
      code: "HOOK_WEBHOOK_REDIRECT_BLOCKED",
    });
    expect(capturedHeaders[HOOK_SIGNATURE_HEADER]).toBeUndefined();
  });

  it("响应体超过 32KB 硬上限时拒绝（同时覆盖 axios maxContentLength 错误与返回缓冲超限）", async () => {
    const overLimitExecutor = createHardenedHookExecutor({
      readEnv: () => undefined,
      assertAndPin: async (rawUrl) => ({
        url: new URL(rawUrl),
        pinnedIp: "93.184.216.34",
        pinned: false,
      }),
      httpRequest: async () => ({
        status: 200,
        data: Buffer.alloc(HOOK_WEBHOOK_MAX_RESPONSE_BYTES + 1, "a"),
      }),
    });

    await expect(
      overLimitExecutor.run(
        "https://93.184.216.34/huge",
        { handlerType: "webhook", event: "PreToolUse" },
        2000,
      ),
    ).rejects.toMatchObject({
      name: "HookSecurityError",
      code: "HOOK_RESPONSE_TOO_LARGE",
    });

    const axiosLimitExecutor = createHardenedHookExecutor({
      readEnv: () => undefined,
      assertAndPin: async (rawUrl) => ({
        url: new URL(rawUrl),
        pinnedIp: "93.184.216.34",
        pinned: false,
      }),
      httpRequest: async () => {
        throw new Error("maxContentLength size of 32768 exceeded");
      },
    });

    await expect(
      axiosLimitExecutor.run(
        "https://93.184.216.34/huge-stream",
        { handlerType: "webhook", event: "PreToolUse" },
        2000,
      ),
    ).rejects.toMatchObject({
      name: "HookSecurityError",
      code: "HOOK_RESPONSE_TOO_LARGE",
    });
  });

  it("Webhook 超时归一化为 HookTimeoutError", async () => {
    const executor = createHardenedHookExecutor({
      readEnv: () => undefined,
      assertAndPin: async (rawUrl) => ({
        url: new URL(rawUrl),
        pinnedIp: "93.184.216.34",
        pinned: false,
      }),
      httpRequest: async () => {
        const err = new Error("timeout of 50ms exceeded") as Error & {
          code?: string;
        };
        err.code = "ECONNABORTED";
        throw err;
      },
    });

    await expect(
      executor.run(
        "https://93.184.216.34/slow",
        { handlerType: "webhook", event: "PreToolUse" },
        50,
      ),
    ).rejects.toBeInstanceOf(HookTimeoutError);
  });
});

describe("hook-executor · Command 安全加固", () => {
  let tmpDir: string;
  let outsideDir: string;

  beforeAll(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), "acf-hook-cmd-allow-"));
    outsideDir = mkdtempSync(path.join(os.tmpdir(), "acf-hook-cmd-outside-"));

    const echoScript = path.join(tmpDir, "inspect-env.sh");
    writeFileSync(
      echoScript,
      [
        "#!/bin/sh",
        "stdin_data=$(cat)",
        'printf \'{"decision":"allow","additionalContext":"PATH=%s|LEAK=%s|ARG1=%s|STDIN=%s"}\' "$PATH" "${ACF_TEST_SECRET_LEAK:-}" "${1:-}" "$stdin_data"',
      ].join("\n"),
      "utf8",
    );
    chmodSync(echoScript, 0o755);

    const bigOutputScript = path.join(tmpDir, "big-output.sh");
    writeFileSync(
      bigOutputScript,
      "#!/bin/sh\nhead -c 40000 /dev/zero | tr '\\0' 'x'\n",
      "utf8",
    );
    chmodSync(bigOutputScript, 0o755);

    const slowScript = path.join(tmpDir, "slow.sh");
    writeFileSync(slowScript, "#!/bin/sh\nsleep 5\n", "utf8");
    chmodSync(slowScript, 0o755);

    const outsideScript = path.join(outsideDir, "escape.sh");
    writeFileSync(outsideScript, "#!/bin/sh\necho pwned\n", "utf8");
    chmodSync(outsideScript, 0o755);

    symlinkSync(outsideScript, path.join(tmpDir, "escape-link.sh"));
  });

  afterAll(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  });

  it("默认关闭：未显式设置 AGENT_HOOKS_ALLOW_COMMAND=true 直接拒绝", async () => {
    const executor = createHardenedHookExecutor({
      readEnv: () => undefined,
    });
    await expect(
      executor.run("inspect-env.sh", { handlerType: "command" }, 1000),
    ).rejects.toMatchObject({
      name: "HookSecurityError",
      code: "HOOK_COMMAND_DISABLED",
    });

    const nonTrueExecutor = createHardenedHookExecutor({
      readEnv: (name) => (name === HOOK_ALLOW_COMMAND_ENV ? "1" : tmpDir),
    });
    await expect(
      nonTrueExecutor.run("inspect-env.sh", { handlerType: "command" }, 1000),
    ).rejects.toMatchObject({
      code: "HOOK_COMMAND_DISABLED",
    });
  });

  it("启用后缺少或非法 AGENT_HOOKS_COMMAND_DIR 直接拒绝", async () => {
    const missingDir = createHardenedHookExecutor({
      readEnv: (name) => (name === HOOK_ALLOW_COMMAND_ENV ? "true" : undefined),
    });
    await expect(
      missingDir.run("inspect-env.sh", { handlerType: "command" }, 1000),
    ).rejects.toMatchObject({ code: "HOOK_COMMAND_DIR_INVALID" });

    const relativeDir = createHardenedHookExecutor({
      readEnv: (name) =>
        name === HOOK_ALLOW_COMMAND_ENV ? "true" : "./relative-dir",
    });
    await expect(
      relativeDir.run("inspect-env.sh", { handlerType: "command" }, 1000),
    ).rejects.toMatchObject({ code: "HOOK_COMMAND_DIR_INVALID" });
  });

  it("禁止一切 shell 元字符与控制字符", () => {
    const malicious = [
      "inspect-env.sh; id",
      "inspect-env.sh | cat /etc/passwd",
      "inspect-env.sh && whoami",
      "inspect-env.sh $(id)",
      "inspect-env.sh `id`",
      "inspect-env.sh > /tmp/out",
      "inspect-env.sh < /etc/passwd",
      "inspect-env.sh 'arg'",
      'inspect-env.sh "arg"',
      "inspect-env.sh\nid",
      "inspect-env.sh\x00id",
      "inspect-env.sh *",
    ];
    for (const cmd of malicious) {
      expect(() => assertNoShellMetacharacters(cmd)).toThrow(HookSecurityError);
    }
  });

  it("禁止白名单目录外的路径、.. 遍历以及指向目录外的符号链接逃逸", async () => {
    const executor = createHardenedHookExecutor({
      readEnv: (name) => {
        if (name === HOOK_ALLOW_COMMAND_ENV) return "true";
        if (name === HOOK_COMMAND_DIR_ENV) return tmpDir;
        return undefined;
      },
    });

    await expect(
      executor.run("/bin/sh", { handlerType: "command" }, 1000),
    ).rejects.toMatchObject({ code: "HOOK_COMMAND_OUTSIDE_ALLOWLIST" });

    await expect(
      executor.run("../escape.sh", { handlerType: "command" }, 1000),
    ).rejects.toMatchObject({ code: "HOOK_COMMAND_OUTSIDE_ALLOWLIST" });

    await expect(
      executor.run(
        path.join(outsideDir, "escape.sh"),
        { handlerType: "command" },
        1000,
      ),
    ).rejects.toMatchObject({ code: "HOOK_COMMAND_OUTSIDE_ALLOWLIST" });

    await expect(
      executor.run("escape-link.sh", { handlerType: "command" }, 1000),
    ).rejects.toMatchObject({ code: "HOOK_COMMAND_OUTSIDE_ALLOWLIST" });
  });

  it("真实执行白名单脚本：shell=false、清空继承环境变量仅留安全 PATH、stdin 收到 JSON", async () => {
    const prevLeak = process.env.ACF_TEST_SECRET_LEAK;
    process.env.ACF_TEST_SECRET_LEAK = "TOP_SECRET_MUST_NOT_LEAK";
    try {
      const executor = createHardenedHookExecutor({
        readEnv: (name) => {
          if (name === HOOK_ALLOW_COMMAND_ENV) return "true";
          if (name === HOOK_COMMAND_DIR_ENV) return tmpDir;
          return undefined;
        },
      });

      const out = await executor.run(
        `${path.join(tmpDir, "inspect-env.sh")} --mode=strict`,
        {
          handlerType: "command",
          event: "PreToolUse",
          toolName: "run_task",
          webhookSecret: "MUST_NOT_APPEAR_IN_STDIN",
        },
        5000,
      );

      expect(out).toContain(`PATH=${HOOK_COMMAND_SAFE_PATH}`);
      expect(out).toContain("LEAK=|");
      expect(out).not.toContain("TOP_SECRET_MUST_NOT_LEAK");
      expect(out).not.toContain("MUST_NOT_APPEAR_IN_STDIN");
      expect(out).toContain("ARG1=--mode=strict");
      expect(out).toContain('"toolName":"run_task"');
    } finally {
      if (prevLeak === undefined) delete process.env.ACF_TEST_SECRET_LEAK;
      else process.env.ACF_TEST_SECRET_LEAK = prevLeak;
    }
  });

  it("真实执行 stdout 超 32KB 与超时均强杀并抛对应错误", async () => {
    const executor = createHardenedHookExecutor({
      readEnv: (name) => {
        if (name === HOOK_ALLOW_COMMAND_ENV) return "true";
        if (name === HOOK_COMMAND_DIR_ENV) return tmpDir;
        return undefined;
      },
    });

    await expect(
      executor.run("big-output.sh", { handlerType: "command" }, 3000),
    ).rejects.toMatchObject({
      name: "HookSecurityError",
      code: "HOOK_RESPONSE_TOO_LARGE",
    });

    await expect(
      executor.run("slow.sh", { handlerType: "command" }, 120),
    ).rejects.toBeInstanceOf(HookTimeoutError);
  });
});
