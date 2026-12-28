import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  accessSync,
  constants as fsConstants,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";

import axios, { type AxiosRequestConfig, type AxiosResponse } from "axios";

import {
  assertAndPinHttpUrl,
  pinnedAxiosConfig,
  type PinnedHttpTarget,
} from "../../../common/utils/safe-http.util";
import { getEnvVar } from "../../../config/env";
import type { HookHandlerType, HookRunContext } from "./hook.util";

/**
 * Wave 21 / Wave 45（W45-4）安全加固版 Hook 执行器端口。
 *
 * - `webhook`：强制走本仓 `assertAndPinHttpUrl` + `pinnedAxiosConfig` SSRF 防护与 DNS 钉住，
 *   禁止 3xx 重定向，强制超时与 32KB 响应体硬上限，支持出站 `X-ACF-Hook-Signature: sha256=...` HMAC 签名。
 * - `command`：默认关闭（需显式 `AGENT_HOOKS_ALLOW_COMMAND=true`）；开启时强制 `shell: false`、
 *   禁止一切 shell 元字符、校验可执行文件经 `realpath` 后位于白名单目录 `AGENT_HOOKS_COMMAND_DIR` 内、
 *   清空全部继承环境变量仅传最小安全 `PATH` 与 stdin JSON。
 *
 * 单测可通过替换 `HOOK_EXECUTOR` provider 或 `createHardenedHookExecutor(options)` 注入替身。
 */
export const HOOK_EXECUTOR = Symbol("AGENT_HOOKS_EXECUTOR");

/** Webhook 响应体硬上限：32KB。 */
export const HOOK_WEBHOOK_MAX_RESPONSE_BYTES = 32 * 1024;
/** Command stdout 硬上限：32KB（防止子进程大输出撑爆控制面内存）。 */
export const HOOK_COMMAND_MAX_STDOUT_BYTES = 32 * 1024;
/** Command stderr 收集上限：4KB。 */
export const HOOK_COMMAND_MAX_STDERR_BYTES = 4 * 1024;
/** 单次执行超时默认值与最大夹紧上限（与 AgentHooksService 同口径）。 */
export const HOOK_EXECUTOR_DEFAULT_TIMEOUT_MS = 5000;
export const HOOK_EXECUTOR_MAX_TIMEOUT_MS = 600_000;
/** Command 子进程允许继承的唯一最小安全 PATH。 */
export const HOOK_COMMAND_SAFE_PATH = "/usr/local/bin:/usr/bin:/bin";
/** Webhook 出站 HMAC-SHA256 签名请求头名。 */
export const HOOK_SIGNATURE_HEADER = "X-ACF-Hook-Signature";

export const HOOK_ALLOW_COMMAND_ENV = "AGENT_HOOKS_ALLOW_COMMAND";
export const HOOK_COMMAND_DIR_ENV = "AGENT_HOOKS_COMMAND_DIR";
export const HOOK_WEBHOOK_SECRET_ENV = "AGENT_HOOKS_WEBHOOK_SECRET";
export const HOOK_WEBHOOK_ALLOW_PRIVATE_NETWORK_ENV =
  "AGENT_HOOKS_WEBHOOK_ALLOW_PRIVATE_NETWORK";

/**
 * 禁止出现在 command handler 中的全部 shell 元字符与控制字符。
 * 即使 `shell: false`，仍显式拒绝一切 shell 拼接/重定向/引号/通配/变量展开/换行/NUL 字符，
 * 避免配置误以为支持 shell 语法或注入不可见控制字符。
 */
const SHELL_METACHAR_PATTERN = /[;|&$`><\\'"(){}[\]*?!~#%^\x00-\x1f\x7f]/;

export type HookSecurityErrorCode =
  | "HOOK_COMMAND_DISABLED"
  | "HOOK_COMMAND_DIR_INVALID"
  | "HOOK_COMMAND_UNSAFE_CHARS"
  | "HOOK_COMMAND_OUTSIDE_ALLOWLIST"
  | "HOOK_COMMAND_NOT_FOUND"
  | "HOOK_COMMAND_NOT_EXECUTABLE"
  | "HOOK_WEBHOOK_REDIRECT_BLOCKED"
  | "HOOK_RESPONSE_TOO_LARGE";

export class HookSecurityError extends Error {
  constructor(
    readonly code: HookSecurityErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "HookSecurityError";
  }
}

export interface HookExecutorContext extends HookRunContext {
  event?: string;
  hookId?: string;
  hookName?: string;
  handlerType?: HookHandlerType;
  /** 可选：单次调用级 webhook HMAC 签名密钥（绝不会序列化到出站 JSON 正文）。 */
  webhookSecret?: string;
}

export interface HookExecutor {
  run(
    handler: string,
    ctx: HookExecutorContext,
    timeoutMs: number,
  ): Promise<string>;
}

export class HookTimeoutError extends Error {
  readonly code = "HOOK_TIMEOUT";

  constructor(timeoutMs: number) {
    super(`Hook 执行超时（${timeoutMs}ms）`);
    this.name = "HookTimeoutError";
  }
}

export interface ParsedCommandHandler {
  executablePath: string;
  args: string[];
  realCommandDir: string;
}

export interface HookExecutorOptions {
  /** 环境读取函数（默认走 ARCH-27 许可出口 `getEnvVar`；单测可注入纯内存 map）。 */
  readEnv?: (name: string) => string | undefined;
  /** SSRF 校验与 DNS pin（默认走 `assertAndPinHttpUrl`）。 */
  assertAndPin?: (
    rawUrl: string,
    opts?: { allowPrivateNetwork?: boolean; policy?: "webhook" | "executor" },
  ) => Promise<PinnedHttpTarget>;
  /** HTTP 请求执行函数（默认走 `axios.request`）。 */
  httpRequest?: (
    config: AxiosRequestConfig,
  ) => Promise<Pick<AxiosResponse, "status" | "data">>;
  /** 子进程启动函数（默认走 `node:child_process.spawn`）。 */
  spawnProcess?: typeof spawn;
  /** 覆盖 webhook 响应体字节上限（默认 32KB）。 */
  maxResponseBytes?: number;
  /** 覆盖 command stdout 字节上限（默认 32KB）。 */
  maxStdoutBytes?: number;
  /** 覆盖 webhook HMAC 密钥（优先级低于 `ctx.webhookSecret`，高于环境变量）。 */
  webhookSecret?: string;
  /** 覆盖是否允许内网 private-lan webhook（默认仅在环境变量开启时允许；元数据段始终禁止）。 */
  allowPrivateNetwork?: boolean;
}

/**
 * 计算出站 Webhook 载荷的 HMAC-SHA256 签名头值：`sha256=<64-hex>`。
 */
export function signHookWebhookPayload(body: string, secret: string): string {
  const digest = createHmac("sha256", secret)
    .update(body, "utf8")
    .digest("hex");
  return `sha256=${digest}`;
}

/**
 * 恒定时间校验 `X-ACF-Hook-Signature` 头（供接收端或单测复核）。
 */
export function verifyHookWebhookSignature(
  body: string,
  secret: string,
  signatureHeader: string | null | undefined,
): boolean {
  if (typeof signatureHeader !== "string" || !secret) return false;
  const expected = Buffer.from(signHookWebhookPayload(body, secret), "utf8");
  const actual = Buffer.from(signatureHeader.trim(), "utf8");
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

function clampTimeoutMs(timeoutMs: number): number {
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs)) {
    return HOOK_EXECUTOR_DEFAULT_TIMEOUT_MS;
  }
  const truncated = Math.trunc(timeoutMs);
  if (truncated < 1) return 1;
  if (truncated > HOOK_EXECUTOR_MAX_TIMEOUT_MS) {
    return HOOK_EXECUTOR_MAX_TIMEOUT_MS;
  }
  return truncated;
}

function isPathStrictlyInsideDir(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(rootDir, targetPath);
  return (
    rel.length > 0 &&
    rel !== "." &&
    rel !== ".." &&
    !rel.startsWith(`..${path.sep}`) &&
    !rel.startsWith("../") &&
    !path.isAbsolute(rel)
  );
}

/**
 * 校验 command handler 不含任何 shell 元字符、控制字符或空白串。
 */
export function assertNoShellMetacharacters(handler: string): string {
  if (typeof handler !== "string") {
    throw new HookSecurityError(
      "HOOK_COMMAND_UNSAFE_CHARS",
      "Hook 命令必须是非空字符串",
    );
  }
  if (SHELL_METACHAR_PATTERN.test(handler)) {
    throw new HookSecurityError(
      "HOOK_COMMAND_UNSAFE_CHARS",
      "Hook 命令包含禁止的 shell 元字符或控制字符",
    );
  }
  const trimmed = handler.trim();
  if (trimmed.length === 0) {
    throw new HookSecurityError(
      "HOOK_COMMAND_UNSAFE_CHARS",
      "Hook 命令不能为空",
    );
  }
  return trimmed;
}

/**
 * 解析并校验 command handler：
 * 1. 拒绝所有 shell 元字符与控制字符；
 * 2. 校验 `commandDir` 为已存在的绝对目录并解析其 `realpath`；
 * 3. 解析可执行文件（绝不查 `$PATH`，相对路径只按 `realCommandDir` 解析）；
 * 4. 校验词法路径与 `realpath` 均严格位于 `realCommandDir` 之内（阻断 `..` 与符号链接逃逸）；
 * 5. 校验目标是普通文件且具备可执行权限。
 */
export function parseAndValidateCommandHandler(
  handler: string,
  commandDir: string | undefined,
): ParsedCommandHandler {
  const cleanHandler = assertNoShellMetacharacters(handler);

  const rawDir = typeof commandDir === "string" ? commandDir.trim() : "";
  if (!rawDir || !path.isAbsolute(rawDir)) {
    throw new HookSecurityError(
      "HOOK_COMMAND_DIR_INVALID",
      `启用 command 钩子必须配置合法的绝对白名单目录 ${HOOK_COMMAND_DIR_ENV}`,
    );
  }

  let realCommandDir: string;
  try {
    realCommandDir = realpathSync(rawDir);
    if (!statSync(realCommandDir).isDirectory()) {
      throw new HookSecurityError(
        "HOOK_COMMAND_DIR_INVALID",
        `白名单目录 ${HOOK_COMMAND_DIR_ENV} 不是有效目录`,
      );
    }
  } catch (error) {
    if (error instanceof HookSecurityError) throw error;
    throw new HookSecurityError(
      "HOOK_COMMAND_DIR_INVALID",
      `白名单目录 ${HOOK_COMMAND_DIR_ENV} 不存在或不可访问`,
    );
  }

  const tokens = cleanHandler.split(/ +/);
  const execToken = tokens[0] ?? "";
  const args = tokens.slice(1);

  if (!execToken || execToken.split(/[\\/]/).includes("..")) {
    throw new HookSecurityError(
      "HOOK_COMMAND_OUTSIDE_ALLOWLIST",
      "Hook 可执行文件路径不允许包含上级目录遍历片段",
    );
  }

  const resolvedRawDir = path.resolve(rawDir);
  const candidatePath = path.isAbsolute(execToken)
    ? path.resolve(execToken)
    : path.resolve(realCommandDir, execToken);

  if (
    !isPathStrictlyInsideDir(realCommandDir, candidatePath) &&
    !isPathStrictlyInsideDir(resolvedRawDir, candidatePath)
  ) {
    throw new HookSecurityError(
      "HOOK_COMMAND_OUTSIDE_ALLOWLIST",
      `Hook 可执行文件必须位于白名单目录 ${HOOK_COMMAND_DIR_ENV} 内`,
    );
  }

  let realExecPath: string;
  try {
    realExecPath = realpathSync(candidatePath);
  } catch {
    throw new HookSecurityError(
      "HOOK_COMMAND_NOT_FOUND",
      "白名单目录内未找到目标 Hook 可执行文件",
    );
  }

  if (!isPathStrictlyInsideDir(realCommandDir, realExecPath)) {
    throw new HookSecurityError(
      "HOOK_COMMAND_OUTSIDE_ALLOWLIST",
      "Hook 可执行文件真实路径越出白名单目录（禁止符号链接逃逸）",
    );
  }

  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(realExecPath);
  } catch {
    throw new HookSecurityError(
      "HOOK_COMMAND_NOT_FOUND",
      "无法读取 Hook 可执行文件元数据",
    );
  }
  if (!stat.isFile()) {
    throw new HookSecurityError(
      "HOOK_COMMAND_NOT_EXECUTABLE",
      "Hook 目标路径必须是普通可执行文件",
    );
  }

  if (process.platform !== "win32") {
    try {
      accessSync(realExecPath, fsConstants.X_OK);
    } catch {
      throw new HookSecurityError(
        "HOOK_COMMAND_NOT_EXECUTABLE",
        "Hook 目标文件缺少可执行权限",
      );
    }
  }

  return { executablePath: realExecPath, args, realCommandDir };
}

function serializeHookPayload(ctx: HookExecutorContext): string {
  const safeCopy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(ctx)) {
    // 绝不把出站签名密钥或函数写进 webhook 请求体 / command stdin。
    if (key === "webhookSecret" || typeof value === "function") continue;
    safeCopy[key] = value;
  }
  return JSON.stringify(safeCopy);
}

function isAxiosTimeoutLike(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) {
    const reason = signal.reason as { name?: unknown } | undefined;
    if (
      !reason ||
      reason.name === "TimeoutError" ||
      reason.name === "AbortError"
    ) {
      return true;
    }
  }
  const candidate = error as
    { name?: unknown; code?: unknown; message?: unknown } | null | undefined;
  const name = String(candidate?.name ?? "");
  const code = String(candidate?.code ?? "");
  return (
    name === "TimeoutError" || code === "ECONNABORTED" || code === "ETIMEDOUT"
  );
}

function isAxiosMaxContentError(error: unknown): boolean {
  const candidate = error as
    { code?: unknown; message?: unknown } | null | undefined;
  const message = String(candidate?.message ?? "");
  return /maxContentLength/i.test(message);
}

function toResponseBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  if (typeof data === "string") return Buffer.from(data, "utf8");
  if (data === null || data === undefined) return Buffer.alloc(0);
  return Buffer.from(JSON.stringify(data), "utf8");
}

function readEnvDefault(name: string): string | undefined {
  // W-22 / ARCH-27：hook-executor 为无 Nest DI 的底层执行器端口，
  // 需按调用实时读取安全开关环境变量（避免模块加载期冻结或绕过单测覆盖）。
  return getEnvVar(name);
}

/**
 * 构造安全加固版 Hook 执行器。
 */
export function createHardenedHookExecutor(
  options: HookExecutorOptions = {},
): HookExecutor {
  const readEnv = options.readEnv ?? readEnvDefault;
  const assertAndPin = options.assertAndPin ?? assertAndPinHttpUrl;
  const httpRequest =
    options.httpRequest ??
    ((config: AxiosRequestConfig) => axios.request(config));
  const spawnProcess = options.spawnProcess ?? spawn;
  const maxResponseBytes =
    options.maxResponseBytes ?? HOOK_WEBHOOK_MAX_RESPONSE_BYTES;
  const maxStdoutBytes =
    options.maxStdoutBytes ?? HOOK_COMMAND_MAX_STDOUT_BYTES;

  async function runCommand(
    handler: string,
    ctx: HookExecutorContext,
    timeoutMs: number,
  ): Promise<string> {
    const allowCommand =
      (readEnv(HOOK_ALLOW_COMMAND_ENV) ?? "").trim().toLowerCase() === "true";
    if (!allowCommand) {
      throw new HookSecurityError(
        "HOOK_COMMAND_DISABLED",
        `本地 command 钩子默认关闭，需显式设置 ${HOOK_ALLOW_COMMAND_ENV}=true 后才可启用`,
      );
    }

    const { executablePath, args, realCommandDir } =
      parseAndValidateCommandHandler(handler, readEnv(HOOK_COMMAND_DIR_ENV));
    const effectiveTimeoutMs = clampTimeoutMs(timeoutMs);
    const stdinPayload = serializeHookPayload(ctx);

    return new Promise<string>((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = spawnProcess(executablePath, args, {
          shell: false,
          windowsHide: true,
          cwd: realCommandDir,
          // 清空全部继承环境变量，仅传最小安全 PATH，杜绝凭据/密钥泄露给子进程。
          env: { PATH: HOOK_COMMAND_SAFE_PATH },
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (error) {
        reject(
          new Error(
            `Hook 命令启动失败：${error instanceof Error ? error.message : String(error)}`,
          ),
        );
        return;
      }

      const stdoutChunks: Buffer[] = [];
      let stdoutBytes = 0;
      const stderrChunks: Buffer[] = [];
      let stderrBytes = 0;
      let settled = false;

      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      const timer = setTimeout(() => {
        finish(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // 忽略进程已退出时的 kill 异常
          }
          reject(new HookTimeoutError(effectiveTimeoutMs));
        });
      }, effectiveTimeoutMs);
      timer.unref?.();

      child.stdout?.on("data", (chunk: Buffer | string) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
        stdoutBytes += buf.byteLength;
        if (stdoutBytes > maxStdoutBytes) {
          finish(() => {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
            reject(
              new HookSecurityError(
                "HOOK_RESPONSE_TOO_LARGE",
                `Hook 命令标准输出超过硬上限（${maxStdoutBytes} 字节）`,
              ),
            );
          });
          return;
        }
        stdoutChunks.push(buf);
      });

      child.stderr?.on("data", (chunk: Buffer | string) => {
        if (settled || stderrBytes >= HOOK_COMMAND_MAX_STDERR_BYTES) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
        const remaining = HOOK_COMMAND_MAX_STDERR_BYTES - stderrBytes;
        const slice =
          buf.byteLength > remaining ? buf.subarray(0, remaining) : buf;
        stderrChunks.push(slice);
        stderrBytes += slice.byteLength;
      });

      child.on("error", (error: Error) => {
        finish(() => {
          reject(new Error(`Hook 命令启动失败：${error.message}`));
        });
      });

      child.on("close", (code: number | null) => {
        finish(() => {
          if (code === 0) {
            resolve(Buffer.concat(stdoutChunks, stdoutBytes).toString("utf8"));
          } else {
            const detail =
              Buffer.concat(stderrChunks, stderrBytes)
                .toString("utf8")
                .trim()
                .slice(0, 500) || "无错误输出";
            reject(new Error(`Hook 命令退出码 ${String(code)}：${detail}`));
          }
        });
      });

      child.stdin?.on("error", () => {
        // 子进程提前退出时 stdin 写入会触发 EPIPE，结果由 close/error 统一收口。
      });

      try {
        child.stdin?.write(stdinPayload);
        child.stdin?.end();
      } catch {
        // 写入失败由 close 的退出码呈现；不抛未捕获同步异常。
      }
    });
  }

  async function runWebhook(
    handler: string,
    ctx: HookExecutorContext,
    timeoutMs: number,
  ): Promise<string> {
    const rawUrl = typeof handler === "string" ? handler.trim() : "";
    const allowPrivateNetwork =
      options.allowPrivateNetwork ??
      (readEnv(HOOK_WEBHOOK_ALLOW_PRIVATE_NETWORK_ENV) ?? "")
        .trim()
        .toLowerCase() === "true";

    // 强制走本仓统一 SSRF 防护（禁止云元数据段、loopback、link-local、未授权私网）+ DNS pin。
    const pinned = await assertAndPin(rawUrl, {
      allowPrivateNetwork,
      policy: "webhook",
    });
    const pinCfg = pinnedAxiosConfig(pinned);

    const effectiveTimeoutMs = clampTimeoutMs(timeoutMs);
    const body = serializeHookPayload(ctx);
    const rawSecret =
      ctx.webhookSecret ??
      options.webhookSecret ??
      readEnv(HOOK_WEBHOOK_SECRET_ENV);
    const secret = typeof rawSecret === "string" ? rawSecret.trim() : "";

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (ctx.event) headers["X-ACF-Hook-Event"] = String(ctx.event);
    if (ctx.hookId) headers["X-ACF-Hook-Id"] = String(ctx.hookId);
    if (secret.length > 0) {
      headers[HOOK_SIGNATURE_HEADER] = signHookWebhookPayload(body, secret);
    }

    const signal = AbortSignal.timeout(effectiveTimeoutMs);
    let response: Pick<AxiosResponse, "status" | "data">;
    try {
      response = await httpRequest({
        method: "POST",
        url: rawUrl,
        data: body,
        headers,
        timeout: effectiveTimeoutMs,
        signal,
        // 禁止 3xx 重定向，避免首跳公网 302 指向元数据段或内网地址。
        maxRedirects: 0,
        // 硬上限 32KB：axios 节点适配器会在接收流阶段即刻截断并销毁连接。
        maxContentLength: maxResponseBytes,
        responseType: "arraybuffer",
        transformRequest: [(data) => data],
        transformResponse: [(data) => data],
        validateStatus: () => true,
        ...pinCfg,
      });
    } catch (error) {
      if (isAxiosTimeoutLike(error, signal)) {
        throw new HookTimeoutError(effectiveTimeoutMs);
      }
      if (isAxiosMaxContentError(error)) {
        throw new HookSecurityError(
          "HOOK_RESPONSE_TOO_LARGE",
          `钩子回调响应体超过硬上限（${maxResponseBytes} 字节）`,
        );
      }
      throw error;
    }

    if (response.status >= 300 && response.status < 400) {
      throw new HookSecurityError(
        "HOOK_WEBHOOK_REDIRECT_BLOCKED",
        `钩子回调禁止 HTTP 重定向（状态 ${response.status}）`,
      );
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`钩子回调返回状态 ${response.status}`);
    }

    const buf = toResponseBuffer(response.data);
    if (buf.byteLength > maxResponseBytes) {
      throw new HookSecurityError(
        "HOOK_RESPONSE_TOO_LARGE",
        `钩子回调响应体超过硬上限（${maxResponseBytes} 字节）`,
      );
    }
    return buf.toString("utf8");
  }

  return {
    async run(handler, ctx, timeoutMs) {
      if (ctx.handlerType === "webhook") {
        return runWebhook(handler, ctx, timeoutMs);
      }
      return runCommand(handler, ctx, timeoutMs);
    },
  };
}

export const defaultHookExecutor: HookExecutor = createHardenedHookExecutor();
