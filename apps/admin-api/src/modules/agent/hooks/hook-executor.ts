import { spawn } from "node:child_process";

import type { HookHandlerType, HookRunContext } from "./hook.util";

/**
 * Wave 21（w21-hooks）：Hook 执行器端口。
 *
 * 生产默认实现执行 command（shell 子进程，stdin 传 ctx JSON）或 webhook
 * （POST ctx JSON）。单测通过替换 `HOOK_EXECUTOR` 的 provider 注入内存替身，
 * 不真起子进程 / 不发网络请求。
 */
export const HOOK_EXECUTOR = Symbol("AGENT_HOOKS_EXECUTOR");

export interface HookExecutorContext extends HookRunContext {
  event?: string;
  hookId?: string;
  hookName?: string;
  handlerType?: HookHandlerType;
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

export const defaultHookExecutor: HookExecutor = {
  async run(handler, ctx, timeoutMs) {
    if (ctx.handlerType === "webhook") {
      return runWebhook(handler, ctx, timeoutMs);
    }
    return runCommand(handler, ctx, timeoutMs);
  },
};

function runCommand(
  handler: string,
  ctx: HookExecutorContext,
  timeoutMs: number,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(handler, {
      shell: true,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new HookTimeoutError(timeoutMs));
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += String(chunk);
    });
    child.on("error", (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Hook 命令启动失败：${error.message}`));
    });
    child.on("close", (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve(stdout);
      } else {
        const detail = stderr.trim().slice(0, 500) || "无错误输出";
        reject(new Error(`Hook 命令退出码 ${String(code)}：${detail}`));
      }
    });
    child.stdin?.on("error", () => {
      // 子进程提前退出时 stdin 写入会 EPIPE，结果由 close/error 统一收口。
    });
    try {
      child.stdin?.write(JSON.stringify(ctx));
      child.stdin?.end();
    } catch {
      // 序列化失败由 close 的退出码呈现；不另造未捕获的同步异常。
    }
  });
}

async function runWebhook(
  handler: string,
  ctx: HookExecutorContext,
  timeoutMs: number,
): Promise<string> {
  let url: URL;
  try {
    url = new URL(handler);
  } catch {
    throw new Error("钩子回调地址无效");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("钩子回调地址只支持安全协议");
  }
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(ctx),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`钩子回调返回状态 ${response.status}`);
  }
  return response.text();
}
